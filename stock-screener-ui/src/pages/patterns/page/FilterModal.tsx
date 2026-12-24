import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { Box, Button, Modal, Text, ToolbarRow } from "@/ui";
import * as palette from "@/ui/palette";
import { PatternFilterRail } from "@/components/patterns/PatternFilterRail";
import { AppliedFilters } from "@/components/patterns/AppliedFilters";
import { formatNumberIN } from "@/utils/ui-helpers";
import type { PatternsPageModel } from "./usePatternsPage";

/**
 * The panel rail needs 896px of container width for three legible columns.
 * `xl` (576px) starved the last column, so size the dialog from that minimum
 * plus its chrome; 94vw keeps the single-column layout usable on a 390px phone.
 * Keep in sync with `FILTER_RAIL_THREE_COL_MIN_PX`.
 */
export const FILTER_MODAL_MAX_WIDTH_PX = 1180;
export const FILTER_MODAL_CONTENT_INSET_PX = 24;
export const FILTER_MODAL_MAX_WIDTH = `min(94vw, ${FILTER_MODAL_MAX_WIDTH_PX}px)`;
/** The default Modal overlay is transparent; without this wash the clipped
 *  page rail behind a phone-width dialog paints glyph slivers beside the panel. */
export const FILTER_MODAL_OVERLAY_COLOR = palette.alpha(palette.BG, 0.78);
/** Palette-derived wash for glyphs cut by the scrollport's top edge mid-scroll. */
export const FILTER_MODAL_EDGE_FADE_CLASS =
  "pointer-events-none absolute inset-x-0 top-0 h-3 bg-gradient-to-b from-fin-surface to-transparent";
const SCROLL_STEP_PX = 80;
/**
 * The draft chip count recomputes on every keystroke; the footer projection
 * waits for a pause so it does not flicker while a number is being typed.
 */
export const FILTER_COUNT_DEBOUNCE_MS = 250;

export type FilterModalModel = Pick<
  PatternsPageModel,
  | "filtersOpen"
  | "setFiltersOpen"
  | "draftDirty"
  | "patterns"
  | "filteredLatest"
  | "displaySummary"
  | "draftFilters"
  | "setDraftFilter"
  | "resetDraft"
  | "applyDraftPreset"
  | "patternImages"
  | "scanReplay"
  | "draftChipCount"
  | "cancelDraft"
  | "applyDraft"
> & {
  // Optional so non-page constructions (stories/fixtures) stay valid; the
  // page model always provides them (read-only scopes disable replay scans).
  replayDisabled?: () => boolean;
  /** Chips currently applied to the results (the Filters badge count). */
  activeFilterCount?: () => number;
  // Result-load state so the footer never claims "0 results shown" while a
  // first load or a failed load owns the surface.
  loading?: PatternsPageModel["loading"];
  error?: PatternsPageModel["error"];
};

/** Draft filter rail modal and its staged-change footer. */
export function FilterModal(props: { model: FilterModalModel }) {
  const m = props.model;
  const [hasOverflow, setHasOverflow] = createSignal(false);
  const [moreBelow, setMoreBelow] = createSignal(false);
  const [scrolled, setScrolled] = createSignal(false);
  let scrollEl: HTMLDivElement | undefined;
  let contentEl: HTMLDivElement | undefined;
  let cueFrame: number | undefined;

  const syncCue = () => {
    if (!scrollEl) return;
    const overflow = scrollEl.scrollHeight - scrollEl.clientHeight;
    setHasOverflow(overflow > 1);
    setMoreBelow(overflow - scrollEl.scrollTop > 1);
    setScrolled(scrollEl.scrollTop > 1);
  };

  // Scroll is a high-frequency stream (a smooth section jump alone fires
  // dozens of events), and each syncCue tick forces a synchronous layout read
  // whose own signal writes (padding-bottom) dirty layout again. Coalesce
  // bursts into one read per animation frame; mount/resize stay synchronous.
  const scheduleCue = () => {
    if (cueFrame !== undefined) return;
    // Environments without rAF (SSR/hydration edge) keep the old behavior.
    if (typeof requestAnimationFrame !== "function") {
      syncCue();
      return;
    }
    cueFrame = requestAnimationFrame(() => {
      cueFrame = undefined;
      syncCue();
    });
  };

  onMount(() => {
    syncCue();
    if (!scrollEl) return;
    // Advanced can expand and change scrollHeight without resizing the viewport.
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(syncCue);
    observer?.observe(scrollEl);
    if (contentEl) observer?.observe(contentEl);
    scrollEl.addEventListener("scroll", scheduleCue, { passive: true });
    onCleanup(() => {
      observer?.disconnect();
      scrollEl?.removeEventListener("scroll", scheduleCue);
      if (cueFrame !== undefined) cancelAnimationFrame(cueFrame);
    });
  });

  // The rail is ~150 controls (four task groups, ~70 pattern tiles) and mounts
  // in one synchronous burst: doing that inside the Filters click blocks the
  // dialog's first frame for a few hundred ms (measured by the page's
  // interaction probe). Paint the dialog shell first, then mount the rail on
  // the next task. The draft is already staged, so nothing is lost.
  const [railReady, setRailReady] = createSignal(false);
  createEffect(() => {
    if (!m.filtersOpen()) {
      setRailReady(false);
      return;
    }
    const timer = window.setTimeout(() => setRailReady(true), 0);
    onCleanup(() => window.clearTimeout(timer));
  });

  createEffect(() => {
    m.filtersOpen();
    m.draftDirty();
    railReady();
    scheduleCue();
  });

  // The footer always names what is applied; while editing, a debounced
  // projection of the draft sits beside it ("N staged · M applied") instead of
  // replacing the applied count with the draft one.
  const [projectedChipCount, setProjectedChipCount] = createSignal(m.draftChipCount());
  createEffect(() => {
    const next = m.draftChipCount();
    if (!m.draftDirty()) {
      setProjectedChipCount(next);
      return;
    }
    const timer = window.setTimeout(() => setProjectedChipCount(next), FILTER_COUNT_DEBOUNCE_MS);
    onCleanup(() => window.clearTimeout(timer));
  });
  const appliedChipCount = () => m.activeFilterCount?.();
  const hintText = () => {
    const applied = appliedChipCount();
    if (m.draftDirty()) {
      return `${formatNumberIN(projectedChipCount())} staged${
        applied != null ? ` · ${formatNumberIN(applied)} applied` : ""
      } · ⌘/Ctrl+Enter`;
    }
    const results = m.filteredLatest().length;
    const appliedPrefix = applied != null ? `${formatNumberIN(applied)} applied · ` : "";
    if (results === 0 && m.loading?.()) return `${appliedPrefix}loading results…`;
    if (results === 0 && m.error?.()) return `${appliedPrefix}results unavailable`;
    const shown = `${formatNumberIN(results)} result${results === 1 ? "" : "s"} shown`;
    return applied != null ? `${formatNumberIN(applied)} applied · ${shown}` : shown;
  };
  // Escape, the backdrop and the title-bar × all call onClose. A dirty draft
  // used to vanish silently even though the title announced unsaved changes;
  // every close now goes through cancelDraft, guarded by a confirm.
  const requestClose = () => {
    if (m.draftDirty()) {
      // happy-dom (tests) has no window.confirm; a non-browser host must not
      // make dismissing the dialog impossible.
      const discard =
        typeof window.confirm === "function"
          ? window.confirm("Discard unsaved filter changes?")
          : true;
      if (!discard) return;
    }
    m.cancelDraft();
  };

  const onScrollKeyDown = (event: KeyboardEvent) => {
    // A focused control (Select, input, combobox) owns its arrow keys: those
    // events bubble out of the rail but must not also scroll the dialog. Only
    // the region itself scrolls when it is the event target.
    if (event.defaultPrevented || event.target !== event.currentTarget) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const region = event.currentTarget as HTMLElement;
    region.scrollTop += event.key === "ArrowDown" ? SCROLL_STEP_PX : -SCROLL_STEP_PX;
    event.preventDefault();
  };

  return (
    <Modal
      opened={m.filtersOpen()}
      onClose={requestClose}
      title={m.draftDirty() ? "Filters · unsaved changes" : "Filters"}
      size={FILTER_MODAL_MAX_WIDTH}
      overlayProps={{ color: FILTER_MODAL_OVERLAY_COLOR }}
      data-testid="patterns-filter-modal"
    >
      <Box className="min-w-0 px-2 pt-2 pb-1" data-testid="patterns-draft-filter-bar">
        <AppliedFilters
          filters={m.draftFilters()}
          patterns={m.patterns()}
          setFilter={m.setDraftFilter}
          resetFilters={m.resetDraft}
          testIdPrefix="patterns-draft"
          heading="Draft"
          placeholder="No filters staged"
        />
      </Box>
      <div className="relative">
        <Box
          ref={(el: HTMLDivElement) => (scrollEl = el)}
          data-testid="patterns-filter-modal-scroll"
          data-scroll="vertical"
          role="region"
          aria-label="Filter controls, scroll for more"
          tabIndex={0}
          onScroll={scheduleCue}
          onKeyDown={onScrollKeyDown}
          className="max-h-[78vh] min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:thin] px-2 pt-2 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
          style={{ "padding-bottom": hasOverflow() ? "20px" : "8px" }}
        >
          <div ref={(el: HTMLDivElement) => (contentEl = el)} className="min-w-0">
            <Show
              when={railReady()}
              fallback={
                <div
                  data-testid="patterns-filter-rail-pending"
                  aria-hidden="true"
                  className="min-h-[240px]"
                />
              }
            >
              <PatternFilterRail
                layout="panel"
                patterns={m.patterns()}
                results={m.filteredLatest()}
                summary={m.displaySummary()}
                filters={m.draftFilters()}
                setFilter={m.setDraftFilter}
                resetFilters={m.resetDraft}
                applyFilters={m.applyDraftPreset}
                images={m.patternImages()}
                onReplayScan={m.scanReplay}
                replayDisabled={m.replayDisabled?.() ?? false}
              />
            </Show>
          </div>
        </Box>
        <div
          data-testid="patterns-filter-modal-top-fade"
          data-scroll-edge="top"
          aria-hidden="true"
          className={scrolled() ? FILTER_MODAL_EDGE_FADE_CLASS : "hidden"}
        />
        <div
          data-testid="patterns-filter-modal-scroll-cue"
          data-scroll-cue="vertical"
          aria-hidden={!moreBelow()}
          className={
            moreBelow()
              ? "pointer-events-none absolute inset-x-0 bottom-0 flex justify-end bg-fin-surface px-1 pt-1 text-ui-micro text-fin-text-muted"
              : "hidden"
          }
        >
          Scroll for more ↓
        </div>
      </div>
      <ToolbarRow
        data-testid="patterns-filter-footer"
        justify="space-between"
        gap={8}
        className="sticky bottom-0 z-30 bg-fin-surface px-2 pb-2"
        style={{ "padding-top": "12px", "border-top": "1px solid", "border-color": "var(--color-fin-border)" }}
      >
        <Button
          size="sm"
          variant="outline"
          onClick={m.resetDraft}
          data-testid="patterns-reset"
        >
          Reset all
        </Button>
        <ToolbarRow gap={8}>
          <Text size="xs" c="dimmed" data-testid="patterns-filters-hint" aria-live="polite">
            {hintText()}
          </Text>
          <Button
            size="sm"
            variant="outline"
            onClick={m.cancelDraft}
            data-testid="patterns-filters-cancel"
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant="filled"
            onClick={m.applyDraft}
            data-testid="patterns-filters-done"
          >
            {m.draftDirty() ? `Apply filters (${formatNumberIN(m.draftChipCount())})` : "Done"}
          </Button>
        </ToolbarRow>
      </ToolbarRow>
    </Modal>
  );
}
