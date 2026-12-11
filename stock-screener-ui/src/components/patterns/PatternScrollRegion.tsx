import { Show, type JSX } from "solid-js";
import { Box } from "@/ui";
import { cn } from "@/ui/cn";
import { ScrollSidewaysCue } from "./ScrollSidewaysCue";

// Normally the table owns its own scrollport (`.paper-tanstack-scroll`).
// Descendant selectors from this wrapper reach the first header/body cell
// through it, so the identifier column stays put while the numeric block
// scrolls. The `!` suffix is required: the table sets an inline
// `background-color: inherit` — and, on the sticky header, an inline
// `z-index: 1`. The header corner's `z-[3]` therefore needs `!` too,
// or the inline z wins over the class and body cells (z-[2]) paint
// over the SYMBOL header.
const STICKY_FIRST_COLUMN = [
  "[&_th:first-of-type]:sticky",
  "[&_th:first-of-type]:left-0",
  "[&_th:first-of-type]:z-[3]!",
  "[&_th:first-of-type]:[background:var(--color-fin-surface-alt)]!",
  "[&_th:first-of-type]:[box-shadow:1px_0_0_0_var(--color-fin-border)]!",
  "[&_td:first-of-type]:sticky",
  "[&_td:first-of-type]:left-0",
  "[&_td:first-of-type]:z-[2]",
  "[&_td:first-of-type]:[background:var(--color-fin-surface)]!",
  "[&_td:first-of-type]:[box-shadow:1px_0_0_0_var(--color-fin-border)]!",
].join(" ");

const KEYBOARD_SCROLL_STEP = 80;

export interface PatternScrollRegionProps {
  children: JSX.Element;
  /** Test id on the labelled, focusable scroll container. */
  testId: string;
  cueTestId: string;
  ariaLabel: string;
  stickyFirstColumn?: boolean;
  className?: string;
  cueClassName?: string;
  /** False when the narrow layout has no sideways scroll to afford. */
  showCue?: boolean;
  /**
   * The region also owns vertical overflow. The table's internal scrollport is
   * neutralised so there is a single scroll owner (one vertical bar) that can
   * be focused, labelled and keyboard-scrolled.
   */
  vertical?: boolean;
}

/**
 * Explicit scroll region for dense pattern results. Horizontal-only by
 * default; `vertical` makes the same labelled region the scroller on both axes.
 * The sideways cue is hidden at desktop widths so it never steals space from
 * the 1600px layout.
 */
export function PatternScrollRegion(props: PatternScrollRegionProps) {
  const onKeyDown = (event: KeyboardEvent) => {
    const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
    const vertical =
      props.vertical === true && (event.key === "ArrowUp" || event.key === "ArrowDown");
    if (!horizontal && !vertical) return;
    const region = event.currentTarget as HTMLElement;
    // Vertical mode disables the table's own scrollport, so the labelled
    // region is the element that actually scrolls.
    const scroller =
      props.vertical === true
        ? region
        : region.querySelector<HTMLElement>(".paper-tanstack-scroll");
    if (!scroller) return;
    if (horizontal) {
      scroller.scrollLeft +=
        event.key === "ArrowRight" ? KEYBOARD_SCROLL_STEP : -KEYBOARD_SCROLL_STEP;
    } else {
      scroller.scrollTop +=
        event.key === "ArrowDown" ? KEYBOARD_SCROLL_STEP : -KEYBOARD_SCROLL_STEP;
    }
    event.preventDefault();
  };

  return (
    <Box className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Attached to the container's top edge: a cue below a full-height table
          ends up stranded far from the columns it describes. */}
      <Show when={props.showCue !== false}>
        <ScrollSidewaysCue testId={props.cueTestId} className={props.cueClassName} />
      </Show>
      <Show when={props.vertical}>
        {/* The shared table clips its own scrollport, which leaves the table
            taller than this region and unreachable. Turning that clip off
            makes this labelled region the single scroll owner; sticky headers
            and sticky first columns then pin against it. Scoped to this
            region so other tables keep their own scrollport. */}
        <style data-testid={`${props.testId}-inner-scroll-off`}>{`
          [data-testid="${props.testId}"] .paper-tanstack-container,
          [data-testid="${props.testId}"] .paper-tanstack-scroll {
            overflow: visible !important;
          }
        `}</style>
      </Show>
      <div
        data-testid={props.testId}
        data-scroll={props.vertical ? "vertical" : "horizontal"}
        role="region"
        aria-label={props.ariaLabel}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-text",
          props.vertical ? "overflow-y-auto overscroll-contain" : "overflow-y-hidden",
          props.stickyFirstColumn ? STICKY_FIRST_COLUMN : undefined,
          props.className,
        )}
      >
        {props.children}
      </div>
    </Box>
  );
}
