import {
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  Show,
  type Accessor,
  type JSX,
} from "solid-js";
import { Box } from "@/ui";
import { cn } from "@/ui/cn";
import { ScrollSidewaysCue } from "./ScrollSidewaysCue";
import { focusWasLost, focusWhenReady } from "./keyboardFocus";

// Normally the table owns its own scrollport (`.paper-tanstack-scroll`).
// Descendant selectors from this wrapper reach the first header/body cell
// through it, so the identifier column stays put while the numeric block
// scrolls. The `!` suffix is required: the table sets an inline
// `background-color: inherit` — and, on the sticky header, an inline
// `z-index: 1`. The header corner's `z-[3]` therefore needs `!` too,
// or the inline z wins over the class and body cells (z-[2]) paint
// over the SYMBOL header.
//
// Body cells inherit the row background instead of forcing the surface:
// the shared cell already resolves to the <tr> tint, and the pinned column
// must not paint over hover (7% primary) or the selected row (inline
// PRIMARY@12%). The header keeps the surface-alt fill so rows scrolling
// underneath never show through it.
const STICKY_FIRST_COLUMN = [
  "[&_th:first-of-type]:sticky",
  "[&_th:first-of-type]:left-0",
  "[&_th:first-of-type]:z-[3]!",
  "[&_th:first-of-type]:[background:var(--color-fin-surface-alt)]!",
  "[&_th:first-of-type]:[box-shadow:1px_0_0_0_var(--color-fin-border)]!",
  "[&_td:first-of-type]:sticky",
  "[&_td:first-of-type]:left-0",
  "[&_td:first-of-type]:z-[2]",
  "[&_td:first-of-type]:[background:inherit]!",
  "[&_td:first-of-type]:[box-shadow:1px_0_0_0_var(--color-fin-border)]!",
].join(" ");

const KEYBOARD_SCROLL_STEP = 80;

/** Body rows the shared table renders; group/header rows are excluded. */
const ROVING_ROW_SELECTOR = 'tbody tr[data-row="stock"]';

const ROVING_ROW_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

export interface RovingRowNavigationOptions {
  /** Element containing the table (the scroll region's root). */
  container: Accessor<HTMLElement | undefined>;
  /** Rows in the rendered body, after sorting/filtering. */
  rowCount: Accessor<number>;
  /** Changes whenever the table element can be replaced (keyed remounts). */
  tableKey?: Accessor<unknown>;
  /** Changes whenever the rendered row data can replace or remove rows. */
  dataKey?: Accessor<unknown>;
}

export interface RovingRowNavigation {
  /** Index of the row that currently owns the single tab stop. */
  index: Accessor<number>;
  /** Attributes for the table's `getRowAttributes`: tab stop, index and ARIA row position. */
  rowAttributes: (index: number) => Record<string, string | number>;
  /** Region keydown hook; true when it consumed the event. */
  onKeyDown: (event: KeyboardEvent) => boolean;
}

/**
 * One-row tab stop + arrow navigation for the pattern tables. Rows are keyed
 * by their absolute body index (virtualized rows keep the index of the full
 * sorted set), so the same contract holds with or without a window mounted.
 *
 * The table also mirrors the full row count onto its `<table>` as
 * `aria-rowcount`: the shared table is owned elsewhere and exposes no table
 * attribute hook, and a windowed body would otherwise announce only the
 * mounted slice. `aria-rowindex` rides on each row through `rowAttributes`.
 */
export function useRovingRowNavigation(options: RovingRowNavigationOptions): RovingRowNavigation {
  const [index, setIndex] = createSignal(0);

  const clamp = (value: number): number => {
    const count = options.rowCount();
    if (count <= 0) return 0;
    return Math.min(Math.max(value, 0), count - 1);
  };

  // Keep the tab stop on a row that still exists after a filter/sort/shrink.
  createEffect(() => {
    const next = clamp(index());
    if (next !== index()) setIndex(next);
  });

  // Clicking (or tabbing into) a row makes it the next tab stop.
  let focusedRow: HTMLElement | null = null;
  createEffect(() => {
    const el = options.container();
    if (!el) return;
    const onFocusIn = (event: FocusEvent) => {
      const row = (event.target as HTMLElement | null)?.closest?.(ROVING_ROW_SELECTOR);
      if (!row || !el.contains(row)) return;
      focusedRow = row as HTMLElement;
      const next = Number(row.getAttribute("data-row-index"));
      if (Number.isFinite(next)) setIndex(clamp(next));
    };
    el.addEventListener("focusin", onFocusIn);
    onCleanup(() => el.removeEventListener("focusin", onFocusIn));
  });

  createEffect(() => {
    options.tableKey?.();
    const el = options.container();
    if (!el) return;
    const table = el.querySelector<HTMLTableElement>("table");
    if (!table) return;
    table.setAttribute("aria-rowcount", String(options.rowCount()));
  });

  const rowAt = (target: number): HTMLElement | null => {
    const el = options.container();
    if (!el) return null;
    for (const row of el.querySelectorAll<HTMLElement>(ROVING_ROW_SELECTOR)) {
      if (Number(row.getAttribute("data-row-index")) === target) return row;
    }
    return null;
  };

  // A filter/sort/live update can remove the focused row (or re-sort it out):
  // the browser drops focus to <body>. Reclaim it on the surviving row at the
  // clamped tab stop, or the scroll region when the table is empty. Never
  // steal focus the user already moved to another control.
  createEffect(() => {
    options.dataKey?.();
    const count = options.rowCount();
    const row = focusedRow;
    if (!row || row.isConnected) return;
    focusedRow = null;
    if (!focusWasLost()) return;
    const el = options.container();
    const next = count > 0 ? Math.min(Math.max(index(), 0), count - 1) : null;
    focusWhenReady(() =>
      next == null ? (el ?? null) : (rowAt(next) ?? el ?? null),
    );
  });

  const rowHeight = (): number => {
    const measured = rowAt(index())?.getBoundingClientRect?.().height ?? 0;
    return measured > 0 ? measured : 18;
  };

  // Wheel/touch scrolling moves the tab stop to the first visible row: the
  // previous row can unmount with the window, and a tab stop that is not in
  // the DOM would leave the table with no row in the tab order. The table's
  // `focusIndex` prop keeps the current tab stop mounted, so syncing it from
  // the viewport also stops a far-away row from anchoring the window.
  // Captured on the container so a table remount (the list's keyed <Show>)
  // does not strand the listener on a detached scrollport.
  createEffect(() => {
    const el = options.container();
    if (!el) return;
    let frame = 0;
    let lastScroller: HTMLElement | null = null;
    const applyScroll = () => {
      frame = 0;
      const scroller = lastScroller;
      lastScroller = null;
      if (!scroller) return;
      // Keyboard focus scrolls the row into view; keep the tab stop there
      // while it is visible instead of snapping back to the viewport's top.
      const height = rowHeight();
      const rowTop = index() * height;
      const rowVisible =
        rowTop + height > scroller.scrollTop && rowTop < scroller.scrollTop + scroller.clientHeight;
      if (rowVisible) return;
      setIndex(clamp(Math.floor(scroller.scrollTop / height)));
    };
    const onScroll = (event: Event) => {
      const scroller = event.target as HTMLElement | null;
      if (!scroller || !scroller.classList.contains("paper-tanstack-scroll")) return;
      lastScroller = scroller;
      // One wheel burst fires dozens of events, and each measurement runs a
      // row query plus a forced layout (getBoundingClientRect). Coalesce the
      // burst into a single measurement on the next frame; the frame reads
      // the scroller's live position, so the last event still wins.
      if (frame !== 0) return;
      if (typeof requestAnimationFrame !== "function") {
        applyScroll();
        return;
      }
      frame = requestAnimationFrame(applyScroll);
    };
    el.addEventListener("scroll", onScroll, { passive: true, capture: true });
    onCleanup(() => {
      el.removeEventListener("scroll", onScroll, { capture: true });
      if (frame !== 0) cancelAnimationFrame(frame);
    });
  });

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return false;
    if (!ROVING_ROW_KEYS.has(event.key)) return false;
    const target = event.target as HTMLElement | null;
    const row = target?.closest?.(ROVING_ROW_SELECTOR) as HTMLElement | null;
    if (!row) return false;
    // Nested controls (chips, links, buttons) keep their own key semantics.
    const control = target?.closest?.(
      "button, a, input, select, textarea, [contenteditable='true']",
    );
    if (control && control !== row) return false;
    const count = options.rowCount();
    if (count <= 0) return false;
    const current = Number(row.getAttribute("data-row-index"));
    const from = Number.isFinite(current) ? current : index();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? count - 1
          : event.key === "ArrowDown"
            ? from + 1
            : from - 1;
    event.preventDefault();
    if (next < 0 || next >= count) return true;
    setIndex(next);
    const mounted = rowAt(next);
    if (mounted) {
      mounted.focus();
      return true;
    }
    // The target sits outside the mounted window (Home/End or a window edge):
    // `focusIndex` mounts it on the same update, so focus once the DOM has
    // settled and the tab stop and focus never disagree.
    queueMicrotask(() => rowAt(next)?.focus());
    return true;
  };

  return {
    index,
    rowAttributes: (rowIndex: number) => ({
      tabIndex: rowIndex === index() ? 0 : -1,
      "data-row-index": rowIndex,
      "aria-rowindex": rowIndex + 1,
    }),
    onKeyDown,
  };
}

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
   * Show the cue at desktop widths too. Only for regions that are actually
   * used on desktop (the patterns toolbar); tables keep the narrow-only cue.
   */
  showCueOnDesktop?: boolean;
  /**
   * Enables vertical arrow-key scrolling. The table's own scrollport keeps
   * ownership of vertical overflow (the virtual window measures it), so the
   * region forwards Up/Down to it instead of neutralising it.
   */
  vertical?: boolean;
  /** Row-navigation hook (see `useRovingRowNavigation`); true consumes the event. */
  onKeyDown?: (event: KeyboardEvent) => boolean;
}

/**
 * Explicit scroll region for dense pattern results. While it overflows
 * sideways the region is the labelled, focusable keyboard surface;
 * horizontal overflow is its own and vertical overflow stays on the table's
 * scrollport (so the virtual window can measure it). The sideways cue is
 * hidden at desktop widths so it never steals space from the 1600px layout.
 */
export function PatternScrollRegion(props: PatternScrollRegionProps) {
  let regionEl: HTMLDivElement | undefined;
  // Unmeasured regions keep their labelled tab stop: removing it is only safe
  // once overflow is actually known. A test DOM without layout (happy-dom
  // reports clientWidth 0) therefore keeps the accessible region.
  const [overflowing, setOverflowing] = createSignal(true);
  let measureFrame = 0;

  const measureOverflow = () => {
    const el = regionEl;
    if (!el) return;
    // Read each layout value once: every read can force layout.
    const clientWidth = el.clientWidth;
    // A zero-width box (hidden panel, or no layout engine) cannot report
    // overflow; never guess a region away from a keyboard user.
    if (clientWidth <= 0) return;
    setOverflowing(el.scrollWidth > clientWidth);
  };

  // Every measurement reads clientWidth/scrollWidth, which forces layout.
  // Scroll and resize fire far faster than a frame, so a burst would thrash
  // layout once per event; one measurement per animation frame is enough
  // because the frame reads the live element (the last event still wins).
  const scheduleMeasure = () => {
    if (measureFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      measureOverflow();
      return;
    }
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      measureOverflow();
    });
  };

  onMount(() => {
    const el = regionEl;
    if (!el) return;
    const resize =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
    resize?.observe(el);
    // The content can grow (more rows/columns) without resizing the region.
    for (const child of Array.from(el.children)) resize?.observe(child);
    // Scroll handlers only read layout and never prevent the scroll, so keep
    // the listener passive and coalesce the burst on the next frame.
    el.addEventListener("scroll", scheduleMeasure, { passive: true });
    window.addEventListener("resize", scheduleMeasure);
    measureOverflow();
    onCleanup(() => {
      resize?.disconnect();
      el.removeEventListener("scroll", scheduleMeasure);
      window.removeEventListener("resize", scheduleMeasure);
      if (measureFrame !== 0) {
        cancelAnimationFrame(measureFrame);
        measureFrame = 0;
      }
    });
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    // Row navigation needs row-targeted events, so the hook runs before the
    // target guard below; it owns its own control checks.
    if (props.onKeyDown?.(event)) return;
    const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
    const vertical =
      props.vertical === true && (event.key === "ArrowUp" || event.key === "ArrowDown");
    if (!horizontal && !vertical) return;
    // A focused control (search input, select, combobox, option) or table row
    // owns its arrow keys: only the region itself scrolls when it is the
    // event target (mirrors FilterModal's scroll dialog).
    if (event.target !== event.currentTarget) return;
    const region = event.currentTarget as HTMLElement;
    // Both axes drive the table's scrollport: it owns vertical overflow (the
    // virtual window reads its scrollTop/clientHeight) and absorbs the
    // horizontal overflow of the min-width table.
    const scroller = region.querySelector<HTMLElement>(".paper-tanstack-scroll") ?? region;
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
          ends up stranded far from the columns it describes. Only rendered
          while the region actually overflows (unmeasured regions keep it, so
          a no-layout host never loses the hint). */}
      <Show when={props.showCue !== false && overflowing()}>
        <ScrollSidewaysCue
          testId={props.cueTestId}
          className={props.cueClassName}
          hideAtDesktop={!props.showCueOnDesktop}
        />
      </Show>
      <div
        ref={(el: HTMLDivElement) => (regionEl = el)}
        data-testid={props.testId}
        data-scroll={props.vertical ? "vertical" : "horizontal"}
        role={overflowing() ? "region" : undefined}
        aria-label={overflowing() ? props.ariaLabel : undefined}
        tabIndex={overflowing() ? 0 : undefined}
        onKeyDown={onKeyDown}
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-text",
          // A flex column bounds the table's Paper to this region's height, so
          // its scrollport (not this region) is the vertical scroller.
          props.vertical ? "flex flex-col overscroll-contain" : undefined,
          props.stickyFirstColumn ? STICKY_FIRST_COLUMN : undefined,
          props.className,
        )}
      >
        {props.children}
      </div>
    </Box>
  );
}
