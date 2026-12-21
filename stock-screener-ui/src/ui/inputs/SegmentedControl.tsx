import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  splitProps,
} from "solid-js";
import { cn } from "../cn";
import { IconChevronLeft, IconChevronRight } from "../icons";
import { FOCUS_RING_INSET, selectedState } from "../selection";
import { typeSize, type TypeRole } from "../typography";
import type { UISegmentedControlProps } from "../types";

/**
 * SegmentedControl = a view switch, not a filter row. One shared bordered
 * track (6px radius, 1px hairline) with 4px-radius items inside, and the
 * active item is a filled inset block — like a physical toggle. Item height
 * (24px) sits deliberately between a Chip (20px) and the track itself.
 */
type NormalizedItem = { value: string; label: string; disabled?: boolean; testId?: string };

type SegBox = { item: number; fontRole: TypeRole; px: number };

/** Opt-in scroll mode: a narrow track scrolls instead of clipping its labels. */
export interface SegmentedControlScrollProps {
  scrollable?: boolean;
  scrollLabel?: string;
  scrollTestId?: string;
}

export const SEGMENTED_SCROLL_LABEL = "Scroll tabs";
export const SEGMENTED_SCROLL_TESTID_SUFFIX = "scroll-affordance";
export const SEGMENTED_SCROLL_STEP_PX = 120;
/** The cue overlay is `w-8`; reserve that much scroll content so it never hides a label. */
export const SEGMENTED_CUE_RESERVE_PX = 32;

// Labels read at 1x in dense toolbars; 9–10px was below the legibility floor.
const SEG_BOX: Record<string, SegBox> = {
  xs: { item: 20, fontRole: "micro", px: 6 },
  sm: { item: 22, fontRole: "micro", px: 7 },
  md: { item: 24, fontRole: "micro", px: 8 },
  lg: { item: 28, fontRole: "micro", px: 10 },
  xl: { item: 32, fontRole: "body", px: 12 },
};

const TRACK_PAD = 2;
const TRACK_RADIUS = 6;
const ITEM_RADIUS = 4;

function segBox(size?: UISegmentedControlProps["size"]): SegBox {
  return SEG_BOX[String(size)] ?? SEG_BOX.md;
}

function normalize(data: UISegmentedControlProps["data"]): NormalizedItem[] {
  return (data ?? []).map((item) => (typeof item === "string" ? { value: item, label: item } : item));
}

/**
 * Same one-pixel-tolerance read as the filter-chip affordance: sub-pixel
 * rounding at the seam must not flicker the cue on and off.
 */
export function shouldShowSegmentedScrollCue(
  scrollWidth: number,
  clientWidth: number,
  scrollLeft: number,
): boolean {
  if (clientWidth <= 0) return false;
  const overflows = scrollWidth > clientWidth + 1;
  const atEnd = scrollLeft + clientWidth >= scrollWidth - 1;
  return overflows && !atEnd;
}

/**
 * Reveal-active rests the track a few px in (the first chip's border+padding
 * offset). Within that snap tolerance of the start there is nothing hidden
 * to the left, and the 32px gutter would only push the first chip's label.
 */
export const SEGMENTED_LEFT_CUE_TOLERANCE_PX = 8;

/** The left cue appears only once the rail has scrolled beyond snap tolerance of the start. */
export function shouldShowSegmentedLeftCue(
  scrollWidth: number,
  clientWidth: number,
  scrollLeft: number,
): boolean {
  if (clientWidth <= 0) return false;
  return scrollWidth > clientWidth + 1 && scrollLeft > SEGMENTED_LEFT_CUE_TOLERANCE_PX;
}

export function SegmentedControl(props: UISegmentedControlProps & SegmentedControlScrollProps) {
  const [known, rest] = splitProps(props, [
    "value",
    "defaultValue",
    "onChange",
    "data",
    "color",
    "size",
    "fullWidth",
    "withItemsBorders",
    "className",
    "style",
    "id",
    "data-testid",
    "scrollable",
    "scrollLabel",
    "scrollTestId",
  ]);

  const isControlled = createMemo(() => known.value !== undefined);
  const [internal, setInternal] = createSignal<string | undefined>(known.defaultValue);
  const current = createMemo(() => (isControlled() ? known.value : internal()));
  const items = createMemo(() => normalize(known.data));
  const box = createMemo(() => segBox(known.size));

  const handleChange = (v: string) => {
    if (!isControlled()) setInternal(v);
    known.onChange?.(v);
  };

  let trackEl: HTMLDivElement | undefined;
  const [showCue, setShowCue] = createSignal(false);
  const [showLeftCue, setShowLeftCue] = createSignal(false);

  const measure = () => {
    if (!known.scrollable || !trackEl) return;
    // The cue chevrons sit in layout margins, so showing one narrows the
    // track - which feeds back into this very measurement. At the overflow
    // boundary that oscillates (a live counter changing the pill width made
    // the tabs flicker every poll). Measure against the unguttered width:
    // adding back the reserve of each visible cue makes the decision
    // independent of the current gutter state.
    const gutter =
      (showCue() ? SEGMENTED_CUE_RESERVE_PX : 0) + (showLeftCue() ? SEGMENTED_CUE_RESERVE_PX : 0);
    const clientWidth = trackEl.clientWidth + gutter;
    setShowCue(
      shouldShowSegmentedScrollCue(trackEl.scrollWidth, clientWidth, trackEl.scrollLeft),
    );
    // First chip active rests at scroll start by construction: never summon
    // the left cue/gutter over its label, even if the rail is scrolled.
    setShowLeftCue(
      shouldShowSegmentedLeftCue(trackEl.scrollWidth, clientWidth, trackEl.scrollLeft) &&
        items()[0]?.value !== current(),
    );
  };

  const revealActive = () => {
    if (!known.scrollable || !trackEl || trackEl.clientWidth <= SEGMENTED_CUE_RESERVE_PX) return;
    const active = trackEl.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!active) return;
    const chips = [...trackEl.querySelectorAll<HTMLButtonElement>("button")];
    // First chip rests flush at the track edge: land exactly 0 (not its seam
    // offset) so no left cue/gutter is invoked over its label.
    if (active === chips[0]) {
      if (trackEl.scrollLeft !== 0) trackEl.scrollLeft = 0;
      measure();
      return;
    }
    const seams = chips.map((chip) => chip.offsetLeft);
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    // The cue chevrons live in layout gutters outside the track on both
    // sides, so the whole track width is available to the active label.
    const visibleWidth = trackEl.clientWidth;
    const minimum =
      left < trackEl.scrollLeft
        ? left
        : right > trackEl.scrollLeft + visibleWidth
          ? right - visibleWidth
          : trackEl.scrollLeft;
    const onSeam = trackEl.scrollLeft === 0 || seams.includes(trackEl.scrollLeft);
    if (onSeam && minimum === trackEl.scrollLeft) return;
    // A minimum-justified offset cuts the preceding chip mid-word at the rail
    // edge. Chips are min-w-max, so offsetLeft is a real seam: land on the
    // first seam that still reveals the whole active label instead. Both
    // chevrons live in layout gutters outside the track (no fade overlays),
    // so a seam landing is clear of them by construction. Moving the track
    // itself keeps ancestors (and window.scrollX) untouched.
    const seam = seams.find((edge) => edge >= minimum) ?? left;
    const next = Math.min(seam, left);
    if (next !== trackEl.scrollLeft) trackEl.scrollLeft = Math.max(0, next);
    measure();
  };

  const scrollRight = () => {
    if (!trackEl) return;
    trackEl.scrollLeft = Math.min(
      trackEl.scrollLeft + SEGMENTED_SCROLL_STEP_PX,
      trackEl.scrollWidth,
    );
    measure();
  };

  const scrollBack = () => {
    if (!trackEl) return;
    trackEl.scrollLeft = Math.max(0, trackEl.scrollLeft - SEGMENTED_SCROLL_STEP_PX);
    measure();
  };

  onMount(() => {
    if (!known.scrollable) return;
    measure();
    window.addEventListener("resize", measure);
    trackEl?.addEventListener("scroll", measure);
    // ResizeObserver sees viewport changes; a MutationObserver catches a changed
    // item list. Both are optional so partial DOM APIs cannot break the mount.
    const resizeObserver =
      typeof ResizeObserver !== "undefined" && trackEl ? new ResizeObserver(measure) : undefined;
    resizeObserver?.observe(trackEl!);
    const mutationObserver =
      typeof MutationObserver !== "undefined" && trackEl
        ? new MutationObserver(measure)
        : undefined;
    mutationObserver?.observe(trackEl!, { childList: true, subtree: true });

    onCleanup(() => {
      window.removeEventListener("resize", measure);
      trackEl?.removeEventListener("scroll", measure);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    });
  });

  createEffect(() => {
    if (!known.scrollable) return;
    void known.data;
    void current();
    const sync = () => {
      revealActive();
      measure();
    };
    queueMicrotask(sync);
    // Both the layout-dependent cue and the active chip need a post-layout
    // read: a value can arrive before mount and a static array has no width
    // at mount time.
    const frame = requestAnimationFrame(sync);
    onCleanup(() => cancelAnimationFrame(frame));
  });

  // Tokens, not palette hexes: the rail has to follow the light scheme like the
  // Tailwind-painted item classes beside it do.
  const trackStyle = createMemo<Record<string, string>>(() => ({
    height: `${box().item + TRACK_PAD * 2 + 2}px`,
    "border-radius": `${TRACK_RADIUS}px`,
    "border-width": "1px",
    "border-style": "solid",
    "border-color": "var(--color-fin-border-control)",
    "background-color": "var(--color-fin-surface)",
    padding: `${TRACK_PAD}px`,
    ...(known.scrollable
      ? {
          "scrollbar-width": "none",
          // Mandatory snap: every resting position is a chip seam aligned to
          // the padding-inset snapport, so the first visible chip always
          // starts clear of the left gutter (proximity snapping re-seated
          // chips flush-left under the old fade after programmatic scrolls).
          "scroll-snap-type": "x mandatory",
        }
      : {}),
  }));

  const itemStyle = createMemo<Record<string, string>>(() => ({
    height: `${box().item}px`,
    "border-radius": `${ITEM_RADIUS}px`,
    "font-size": `${typeSize(box().fontRole)}px`,
    "line-height": "1",
    "font-weight": "600",
    "padding-left": `${box().px}px`,
    "padding-right": `${box().px}px`,
  }));

  const rootClass = createMemo(() =>
    cn(
      "inline-flex items-stretch gap-0",
      known.scrollable
        ? "min-w-0 w-full overflow-x-auto whitespace-nowrap"
        : "overflow-hidden",
      known.fullWidth || known.scrollable ? "w-full" : "",
      known.className,
    ),
  );

  /** Roving tab stop: the selected item, or the first item when none is. */
  const tabStopIndex = createMemo(() => {
    const list = items();
    const active = list.findIndex((item) => item.value === current());
    return active >= 0 ? active : list.findIndex((item) => !item.disabled);
  });

  /**
   * Arrow keys move focus across the rail (Home/End jump to the ends). The
   * items are toggle buttons, so focus does not select: Enter/Space still does.
   */
  const handleKeyDown = (e: KeyboardEvent) => {
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
    if (!keys.includes(e.key) || !trackEl) return;
    const buttons = [...trackEl.querySelectorAll<HTMLButtonElement>("button[data-value]:not(:disabled)")];
    if (buttons.length === 0) return;
    e.preventDefault();
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const fallback = Math.max(buttons.findIndex((b) => b.dataset.value === current()), 0);
    const index = from >= 0 ? from : fallback;
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? buttons.length - 1
          : e.key === "ArrowLeft" || e.key === "ArrowUp"
            ? Math.max(index - 1, 0)
            : Math.min(index + 1, buttons.length - 1);
    buttons[next].focus();
  };

  const cueLabel = createMemo(
    () => known.scrollLabel ?? SEGMENTED_SCROLL_LABEL,
  );
  const cueTestId = createMemo(
    () =>
      known.scrollTestId ??
      `${known["data-testid"] ?? "segmented"}${SEGMENTED_SCROLL_TESTID_SUFFIX}`,
  );
  const leftCueLabel = createMemo(() => `${cueLabel()} left`);
  const leftCueTestId = createMemo(() => `${cueTestId()}-left`);

  const track = () => (
    <div
      ref={(el) => (trackEl = el)}
      role="group"
      id={known.id}
      data-testid={known["data-testid"]}
      className={rootClass()}
      style={{ ...trackStyle(), ...known.style }}
      onKeyDown={handleKeyDown}
      {...rest}
      data-segmented-scroll-track={known.scrollable ? "" : undefined}
    >
      <For each={items()}>{(item, index) => (
        <button
          type="button"
          aria-pressed={current() === item.value}
          data-value={item.value}
          data-testid={item.testId}
          tabindex={index() === tabStopIndex() ? 0 : -1}
          disabled={item.disabled}
          onClick={() => {
            if (item.disabled) return;
            handleChange(item.value);
          }}
          className={cn(
            "flex-1 inline-flex items-center justify-center border cursor-pointer select-none whitespace-nowrap transition-colors",
            known.scrollable && "min-w-max snap-start",
            current() === item.value
              ? selectedState(known.color)
              : "border-transparent bg-transparent text-fin-text-muted hover:bg-fin-surface-alt/60 active:bg-fin-surface-alt/80",
            item.disabled && "opacity-[0.45] cursor-not-allowed",
            // The rail clips its items (overflow-hidden, or a scroll owner), so
            // the shared focus ring is painted inside the chip, not offset
            // outside where the rail would cut it off.
            FOCUS_RING_INSET,
          )}
          style={itemStyle()}
        >
          {item.label}
        </button>
      )}</For>
    </div>
  );

  return (
    <Show when={known.scrollable} fallback={track()}>
      {/* Both chevrons sit in real layout gutters (wrapper margins), never as
          fades over chips: the track shifts by the reserve while a cue shows,
          so resting labels stay fully clear of it. */}
      <div
        className="relative inline-flex min-w-0 max-w-full"
        style={{
          "margin-left": showLeftCue() ? `${SEGMENTED_CUE_RESERVE_PX}px` : "0px",
          "margin-right": showCue() ? `${SEGMENTED_CUE_RESERVE_PX}px` : "0px",
        }}
      >
        {track()}
        <Show when={showLeftCue()}>
          <div
            className="pointer-events-none absolute inset-y-0 flex w-8 items-center justify-center"
            style={{ left: `-${SEGMENTED_CUE_RESERVE_PX}px` }}
          >
            <button
              type="button"
              aria-label={leftCueLabel()}
              data-testid={leftCueTestId()}
              tabIndex={-1}
              className="pointer-events-auto flex h-5 w-5 items-center justify-center rounded-sm text-fin-text hover:text-fin-primary"
              onClick={scrollBack}
            >
              <IconChevronLeft size={14} />
            </button>
          </div>
        </Show>
        <Show when={showCue()}>
          <div
            className="pointer-events-none absolute inset-y-0 flex w-8 items-center justify-center"
            style={{ right: `-${SEGMENTED_CUE_RESERVE_PX}px` }}
          >
            <button
              type="button"
              aria-label={cueLabel()}
              data-testid={cueTestId()}
              // The item buttons already own the tab stops; the cue stays out
              // of the tab order so scrolling adds no second stop.
              tabIndex={-1}
              className="pointer-events-auto flex h-5 w-5 items-center justify-center rounded-sm text-fin-text hover:text-fin-primary"
              onClick={scrollRight}
            >
              <IconChevronRight size={14} />
            </button>
          </div>
        </Show>
      </div>
    </Show>
  );
}
