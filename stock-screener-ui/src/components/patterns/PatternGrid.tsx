import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { Box } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { useSymbolDock } from "@/components/common/symbolDockContext";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
import { getChartPatternsState, isLiveUniverse, subscribeToFields } from "@/state/chartPatterns";
import { isFreshLiveHit, PatternCard } from "./PatternCard";
import { sameHitContent } from "@/utils/patterns/hitEquality";
import { focusWasLost, focusWhenReady } from "./keyboardFocus";

export interface PatternGridProps {
  hits: PatternHitDTO[];
  onSelect: (hit: PatternHitDTO) => void;
  onExpand?: (hit: PatternHitDTO) => void;
  onShowMembers?: (symbol: string) => void;
  activeHit?: PatternHitDTO | null;
  /** Emits the displayed hits (after live-only/newest controls) for CSV export. */
  onOrderChange?: (hits: PatternHitDTO[]) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

/**
 * Stable identity of a grid row: the fields the dock already uses to decide
 * which hit is open. Mutable enrichment (confidence, status, last_close, …) is
 * deliberately excluded - an updated row keeps its identity, and therefore its
 * card and chart instance, instead of being torn down and rebuilt.
 */
function hitIdentity(hit: PatternHitDTO): string {
  return `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date ?? ""}|${hit.end_date ?? ""}`;
}

/**
 * Mounted-row budget floor for the grid window. The window slides with the
 * results scroll container, so this is how many rows mount at once when the
 * viewport is unmeasured (first paint, hidden panel), not a cap on how far the
 * grid can be browsed.
 */
export const GRID_ROW_WINDOW_BUDGET = 8;
/** Extra rows mounted on each side of the visible range. */
const GRID_ROW_WINDOW_OVERSCAN = 2;
/** Card width floor of the grid template below; keep the two in sync. */
const GRID_CARD_MIN_WIDTH = 310;
/** `gap-2` between grid cells, in px. */
const GRID_GAP = 8;
/** Row height assumed before anything has been measured. */
const DEFAULT_ROW_HEIGHT = 240;

/**
 * Nearest scrollable ancestor of the grid. The results page owns the scroll
 * region, so the grid finds it instead of taking a ref into a parent it does
 * not own. `data-scroll` is the explicit hook the page already sets;
 * computed overflow catches any other embedding.
 */
function findScrollParent(from: HTMLElement | null): HTMLElement | null {
  for (let node = from?.parentElement ?? null; node; node = node.parentElement) {
    if (node.dataset.scroll === "vertical") return node;
    if (typeof getComputedStyle === "function") {
      const overflowY = getComputedStyle(node).overflowY;
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    }
  }
  return null;
}

/** First row whose bottom edge is past `target` (binary search over prefix offsets). */
function rowAtOffset(offsets: Float64Array, target: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= target) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo);
}

/**
 * Newest-first rank for the live sort: a fresh hit's displayed age (bars ago),
 * or null for everything else. Non-fresh cards sort after every fresh one and
 * keep their source order through the comparator's `order` tie-break.
 */
function liveNewestRank(hit: PatternHitDTO): number | null {
  if (!isFreshLiveHit(hit)) return null;
  return typeof hit.bars_ago === "number" && Number.isFinite(hit.bars_ago)
    ? hit.bars_ago
    : Number.MAX_SAFE_INTEGER;
}

function compareLiveNewest(
  a: { hit: PatternHitDTO; order: number },
  b: { hit: PatternHitDTO; order: number },
): number {
  const rankA = liveNewestRank(a.hit);
  const rankB = liveNewestRank(b.hit);
  if (rankA !== rankB) {
    if (rankA === null) return 1;
    if (rankB === null) return -1;
    return rankA - rankB;
  }
  return a.order - b.order;
}

/** Compact chip chrome shared by the grid's live controls (one line, no reflow). */
function liveChipClass(active: boolean): string {
  return `inline-flex h-6 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-fin border px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-fin-primary ${
    active
      ? "border-fin-primary bg-fin-primary/12 font-semibold text-[var(--ui-badge-primary-text)]"
      : "border-fin-border bg-fin-surface text-fin-text-muted hover:border-fin-primary hover:text-fin-text"
  }`;
}

export function PatternGrid(props: PatternGridProps) {
  const dock = useSymbolDock();
  // Live pseudo-universe scope, read through the store's public API (the grid
  // is the one subscriber; each card receives the boolean as a reactive prop).
  // Hits under `live` come from the backend live loop, so a fresh one is a
  // "fresh live hit" - no extra per-hit marker exists on the wire.
  const liveScope = useStoreSnapshot(
    (callback) => subscribeToFields(["universe"], callback),
    () => isLiveUniverse(getChartPatternsState().universe),
  );
  // Local view controls: "Live only" narrows to fresh live cards and "Newest
  // live first" reorders them. Both are scoped to the live pseudo-universe
  // (the controls only render there), so leaving live always shows the full
  // list again without touching the page's filters or the store.
  const [liveOnly, setLiveOnly] = createSignal(false);
  const [liveFirst, setLiveFirst] = createSignal(false);
  // Turning the live filter off restores the pre-filter scroll offset: the
  // filtered list is shorter, so the browser clamps the region while filtered.
  // The scroll region belongs to the results page, so find it from the clicked
  // control instead of taking a ref into a parent we do not own.
  let rememberedScrollTop = 0;
  const toggleLiveOnly = (event: MouseEvent) => {
    const button = event.currentTarget as HTMLElement;
    const region =
      button.closest<HTMLElement>('[data-scroll="vertical"]') ??
      button.closest<HTMLElement>('[data-testid="patterns-grid-scroll-region"]');
    if (!liveOnly()) {
      rememberedScrollTop = region?.scrollTop ?? 0;
      setLiveOnly(true);
      return;
    }
    setLiveOnly(false);
    if (region) queueMicrotask(() => { region.scrollTop = rememberedScrollTop; });
  };
  const activeIdentity = createMemo(() => {
    const hit = props.activeHit ?? null;
    return hit
      ? {
          symbol: hit.symbol,
          timeframe: hit.timeframe,
          pattern_id: hit.pattern_id,
          start_date: hit.start_date,
          end_date: hit.end_date,
        }
      : null;
  });

  /**
   * Identity of the docked hit, resolved once per active change instead of
   * rebuilding a dedupe key per card (200 string allocations per render).
   * Field equality matches `fullscreenDedupeKey` without the join.
   */
  const isActive = (hit: PatternHitDTO): boolean => {
    const active = activeIdentity();
    if (!active) return false;
    return (
      active.symbol === hit.symbol &&
      active.timeframe === hit.timeframe &&
      active.pattern_id === hit.pattern_id &&
      active.start_date === hit.start_date &&
      active.end_date === hit.end_date
    );
  };

  // `<For>` keys by reference, so a results refresh that sends a new array
  // with fresh objects for every row used to remount every card (and dispose +
  // re-init every mini chart). Key the rows by stable identity and resolve the
  // current hit reactively instead: unchanged rows keep their card, and an
  // updated row updates its card in place. Duplicate identities get an
  // occurrence suffix so keys stay unique. A row whose payload is unchanged
  // keeps its previous object, so not even its chart option is rebuilt.
  let previousByKey = new Map<string, PatternHitDTO>();
  const rows = createMemo(() => {
    const seen = new Map<string, number>();
    const entries: Array<{ key: string; hit: PatternHitDTO; order: number }> = [];
    const byKey = new Map<string, PatternHitDTO>();
    for (const hit of props.hits) {
      const base = hitIdentity(hit);
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      const key = occurrence === 0 ? base : `${base}#${occurrence}`;
      const previous = previousByKey.get(key);
      const resolved = previous && sameHitContent(previous, hit) ? previous : hit;
      entries.push({ key, hit: resolved, order: entries.length });
      byKey.set(key, resolved);
    }
    // Every key keeps its resolved hit even while filtered out, so turning the
    // filter off restores the exact same objects (and card state) for rows that
    // did not change meanwhile.
    previousByKey = byKey;

    const live = liveScope();
    const visible =
      liveOnly() && live ? entries.filter((entry) => isFreshLiveHit(entry.hit)) : entries;
    const ordered =
      liveFirst() && live ? [...visible].sort(compareLiveNewest) : visible;
    return { keys: ordered.map((entry) => entry.key), byKey };
  });
  createEffect(() => {
    const current = rows();
    const ordered: PatternHitDTO[] = [];
    for (const key of current.keys) {
      const hit = current.byKey.get(key);
      if (hit) ordered.push(hit);
    }
    props.onOrderChange?.(ordered);
  });

  // Row window. The server returns up to 1000 hits and every card mounts a
  // chart, so rows mount around the results viewport instead of all at once.
  // The scroll container belongs to the results page; it is resolved at mount.
  // Prefix offsets over measured row heights drive the slice and spacer rows
  // keep the scrollbar honest. Until the container is resolved the grid stays
  // windowed (bounded first paint); with no scrollable ancestor it falls back
  // to the pre-window full mount.
  let gridEl: HTMLDivElement | undefined;
  const [scrollOwner, setScrollOwner] = createSignal<HTMLElement | null | undefined>(undefined);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const [gridWidth, setGridWidth] = createSignal(0);
  const [heightsVersion, setHeightsVersion] = createSignal(0);
  const [focusKey, setFocusKey] = createSignal<string | null>(null);
  const cardHeights = new Map<string, number>();
  let averageCardHeight = DEFAULT_ROW_HEIGHT;
  let geometryFrame = 0;
  let measureFrame = 0;
  let measureForce = false;
  // Keys whose hit changed since the last measure: they get re-measured even
  // though they already have a height. Null means no per-key request.
  let measureKeys: Set<string> | null = null;
  const windowed = () => scrollOwner() !== null;

  // Column count follows the width auto-fill resolves: a column appears
  // exactly when a >=310px card plus the gap fits.
  const columns = createMemo(() => {
    const width = gridWidth();
    if (!(width > 0)) return 1;
    return Math.max(1, Math.floor((width + GRID_GAP) / (GRID_CARD_MIN_WIDTH + GRID_GAP)));
  });

  /** Prefix pixel offsets per row: measured card heights win, the average fills the rest. */
  const rowOffsets = createMemo(() => {
    heightsVersion();
    const keys = rows().keys;
    const cols = columns();
    const rowCount = Math.ceil(keys.length / cols);
    const offsets = new Float64Array(rowCount + 1);
    let y = 0;
    for (let row = 0; row < rowCount; row += 1) {
      offsets[row] = y;
      let height = 0;
      for (let i = row * cols; i < Math.min((row + 1) * cols, keys.length); i += 1) {
        height = Math.max(height, cardHeights.get(keys[i]) ?? averageCardHeight);
      }
      y += height > 0 ? height : averageCardHeight;
    }
    offsets[rowCount] = y;
    return offsets;
  });

  // The visible range plus overscan, never fewer than the mounted budget (so
  // the first paint and a hidden container still mount a page).
  const rowWindow = createMemo(() => {
    const offsets = rowOffsets();
    const total = offsets.length - 1;
    if (!windowed() || total === 0) return { start: 0, end: total, top: 0, bottom: 0 };
    const budget = Math.min(GRID_ROW_WINDOW_BUDGET, total);
    const scroll = scrollTop();
    const viewport = viewportHeight();
    const first = rowAtOffset(offsets, scroll);
    const last = viewport > 0 ? rowAtOffset(offsets, scroll + viewport) + 1 : first + 1;
    const start = Math.max(0, Math.min(first - GRID_ROW_WINDOW_OVERSCAN, total - budget));
    const end = Math.min(total, Math.max(last + GRID_ROW_WINDOW_OVERSCAN, start + budget));
    return { start, end, top: offsets[start], bottom: offsets[total] - offsets[end] };
  });

  const windowedKeys = createMemo(() => {
    const keys = rows().keys;
    const cols = columns();
    const window = rowWindow();
    return keys.slice(window.start * cols, Math.min(keys.length, window.end * cols));
  });

  // The card that owns the grid's single tab stop. A focused card stays the
  // owner while it is mounted; otherwise the first mounted card keeps the
  // grid reachable from the keyboard.
  const activeKey = createMemo<string | null>(() => {
    const focused = focusKey();
    const mounted = windowedKeys();
    if (focused && mounted.includes(focused)) return focused;
    return mounted[0] ?? rows().keys[0] ?? null;
  });

  const cardFor = (key: string): HTMLElement | null => {
    const cards = gridEl?.querySelectorAll<HTMLElement>("[data-window-card]") ?? [];
    for (const card of cards) {
      if (card.dataset.windowCard === key) return card;
    }
    return null;
  };

  // One tab stop for the grid: the active card's wrapper is tabbable and its
  // inner controls keep their natural order; every other card's controls leave
  // the tab order until arrow navigation makes that card active.
  createEffect(() => {
    const grid = gridEl;
    const active = activeKey();
    windowedKeys();
    if (!grid) return;
    for (const card of grid.querySelectorAll<HTMLElement>("[data-window-card]")) {
      const isActive = card.dataset.windowCard === active;
      const controls = card.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex]',
      );
      for (const control of controls) {
        if (control === card) continue;
        const next = isActive ? 0 : -1;
        if (control.tabIndex !== next) control.tabIndex = next;
      }
    }
  });

  // The focused card leaving the mounted window must not drop focus to
  // <body>. A card scrolled outside the window hands focus to the results
  // scroll region (its own tab stop); a card removed by a filter/live update
  // hands it to the nearest surviving card.
  createEffect(
    on(
      windowedKeys,
      (mounted) => {
        const key = focusKey();
        if (!key || mounted.includes(key)) return;
        if (!focusWasLost()) return;
        setFocusKey(null);
        if (!rows().keys.includes(key)) {
          const nextKey = mounted[0] ?? rows().keys[0];
          if (nextKey) {
            setFocusKey(nextKey);
            focusWhenReady(() => cardFor(nextKey));
          }
          return;
        }
        scrollOwner()?.focus?.({ preventScroll: true });
      },
      { defer: true },
    ),
  );

  // Scroll/resize only record geometry; reads happen once per frame so a fast
  // scroll never interleaves layout reads with DOM writes.
  const flushGeometry = () => {
    geometryFrame = 0;
    const scroll = scrollOwner();
    if (!scroll) return;
    setScrollTop(scroll.scrollTop);
    setViewportHeight(scroll.clientHeight);
    if (gridEl) setGridWidth(gridEl.clientWidth);
  };
  const scheduleGeometry = () => {
    if (geometryFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      flushGeometry();
      return;
    }
    geometryFrame = requestAnimationFrame(flushGeometry);
  };

  // One batched read pass over mounted cards, then a single signal write. Only
  // unmeasured cards (and the keys whose hit changed) are read; a full pass is
  // reserved for a column change. A live update must never force a layout read of
  // every mounted card just to rediscover the same heights.
  const measureMountedCards = (force: boolean, keys: ReadonlySet<string> | null) => {
    if (!gridEl) return;
    let changed = false;
    let sum = 0;
    let count = 0;
    for (const card of gridEl.querySelectorAll<HTMLElement>("[data-window-card]")) {
      const key = card.dataset.windowCard;
      if (!key) continue;
      if (!force && !keys?.has(key) && cardHeights.has(key)) continue;
      const height = card.getBoundingClientRect().height;
      if (!(height > 0)) continue;
      sum += height;
      count += 1;
      const previous = cardHeights.get(key);
      if (previous === undefined || Math.abs(previous - height) >= 0.5) {
        cardHeights.set(key, height);
        changed = true;
      }
    }
    // A one-card re-measure must not swing the estimate every unmeasured row
    // uses for its spacer height; only a full pass updates it.
    if (count > 0 && keys === null) averageCardHeight = sum / count;
    if (changed) setHeightsVersion((version) => version + 1);
  };
  const scheduleMeasure = (options: { force?: boolean; keys?: Iterable<string> } = {}) => {
    if (options.force) measureForce = true;
    if (options.keys) {
      measureKeys ??= new Set();
      for (const key of options.keys) measureKeys.add(key);
    }
    if (measureFrame !== 0) return;
    const run = () => {
      measureFrame = 0;
      const forced = measureForce;
      const keys = measureKeys;
      measureForce = false;
      measureKeys = null;
      measureMountedCards(forced, keys);
    };
    if (typeof requestAnimationFrame !== "function") {
      run();
      return;
    }
    measureFrame = requestAnimationFrame(run);
  };

  createEffect(on(windowedKeys, () => scheduleMeasure(), { defer: true }));
  createEffect(on(columns, () => scheduleMeasure({ force: true }), { defer: true }));
  // A live update re-sends every DTO, but content-equal rows keep their previous
  // object: only new or genuinely changed rows can change height, so those are
  // the only cards re-measured.
  createEffect(
    on(
      rows,
      (current, previous) => {
        if (!previous) return;
        const changed = new Set<string>();
        for (const [key, hit] of current.byKey) {
          if (previous.byKey.get(key) !== hit) changed.add(key);
        }
        if (changed.size > 0) scheduleMeasure({ keys: changed });
      },
      { defer: true },
    ),
  );

  onMount(() => {
    const grid = gridEl;
    const scroll = findScrollParent(grid ?? null);
    setScrollOwner(scroll);
    if (!grid || !scroll) return;
    setScrollTop(scroll.scrollTop);
    setViewportHeight(scroll.clientHeight);
    setGridWidth(grid.clientWidth);
    scroll.addEventListener("scroll", scheduleGeometry, { passive: true });
    window.addEventListener("resize", scheduleGeometry);
    const resize =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleGeometry) : null;
    resize?.observe(scroll);
    resize?.observe(grid);
    onCleanup(() => {
      scroll.removeEventListener("scroll", scheduleGeometry);
      window.removeEventListener("resize", scheduleGeometry);
      resize?.disconnect();
    });
  });

  onCleanup(() => {
    if (typeof cancelAnimationFrame !== "function") return;
    if (geometryFrame !== 0) cancelAnimationFrame(geometryFrame);
    if (measureFrame !== 0) cancelAnimationFrame(measureFrame);
    geometryFrame = 0;
    measureFrame = 0;
  });

  // Move across cards in reading order, wrapping rows by the resolved column
  // count. Cards scrolled outside the mounted window are brought into view
  // first so focus always lands on a real node.
  const ensureCardMounted = (key: string) => {
    const scroll = scrollOwner();
    if (scroll) {
      const keys = rows().keys;
      const index = keys.indexOf(key);
      if (index < 0) return;
      const offsets = rowOffsets();
      const row = Math.floor(index / columns());
      const rowTop = offsets[row] ?? 0;
      const rowBottom = offsets[row + 1] ?? rowTop + DEFAULT_ROW_HEIGHT;
      const viewTop = scroll.scrollTop;
      const viewBottom = viewTop + scroll.clientHeight;
      if (rowTop < viewTop) {
        scroll.scrollTop = rowTop;
        flushGeometry();
      } else if (scroll.clientHeight > 0 && rowBottom > viewBottom) {
        scroll.scrollTop = Math.max(0, rowBottom - scroll.clientHeight);
        flushGeometry();
      }
    }
    focusWhenReady(() => cardFor(key), 3);
  };

  const moveCard = (event: KeyboardEvent, key: string): void => {
    const keys = rows().keys;
    if (keys.length === 0) return;
    const current = Math.max(0, keys.indexOf(key));
    const cols = columns();
    let next = current;
    switch (event.key) {
      case "ArrowRight":
        next = current + 1;
        break;
      case "ArrowLeft":
        next = current - 1;
        break;
      case "ArrowDown":
        next = current + cols;
        break;
      case "ArrowUp":
        next = current - cols;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = keys.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const targetKey = keys[Math.min(Math.max(next, 0), keys.length - 1)];
    setFocusKey(targetKey);
    ensureCardMounted(targetKey);
  };

  const onCardKeyDown = (event: KeyboardEvent, key: string, hit: PatternHitDTO): void => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Enter" || event.key === " ") {
      // Inner controls (Details, expand, links) activate themselves; only the
      // card wrapper's own focus activates the whole card.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      props.onSelect(hit);
      return;
    }
    if (event.key === "Escape") {
      // PatternCard closes its own disclosure for keys inside the card; when
      // focus sits on the wrapper, close the open Details and hand focus back.
      if (event.target !== event.currentTarget) return;
      const toggle = cardFor(key)?.querySelector<HTMLButtonElement>(
        '[data-testid^="patterns-card-details-toggle-"][aria-expanded="true"]',
      );
      if (!toggle) return;
      event.preventDefault();
      event.stopPropagation();
      toggle.click();
      toggle.focus({ preventScroll: true });
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, select, [contenteditable='true']")) return;
    moveCard(event, key);
  };

  // Column count follows the grid's own width, not the viewport: opening the
  // docked chart shrinks the region this grid sits in, and a viewport-based
  // count kept 4 columns there, crushing cards to initials. auto-fill keeps
  // the contract "every card >= 310px" at EVERY width instead of only between
  // fixed breakpoints: the old @2xl/@5xl/@7xl steps left a 1-column hole up to
  // 668px (one 668px card) and never added a 5th column (583px cards on a
  // 2560 monitor). `min(310px, 100%)` avoids horizontal overflow when the
  // region itself is narrower than one card.
  // items-start: a card that opens its Details panel must not stretch every
  // sibling in its grid row (grid items stretch by default).
  return (
    <Box className="min-w-0" data-testid="patterns-grid-container">
      {/* Live controls: one compact line using the same chip recipe as the live
          status chips in ResultsView. The line exists for the whole live scope
          (not per filter state), so toggling never reflows the header. */}
      <Show when={liveScope()}>
        <Box
          data-testid="patterns-grid-controls"
          className="mb-1 flex min-w-0 flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            data-testid="patterns-grid-live-only"
            aria-pressed={liveOnly()}
            title="Show only cards with a fresh live hit"
            onClick={toggleLiveOnly}
            className={liveChipClass(liveOnly())}
          >
            Live only
          </button>
          <button
            type="button"
            data-testid="patterns-grid-live-sort"
            aria-pressed={liveFirst()}
            title="Newest live hit first; other cards keep their order"
            onClick={() => setLiveFirst((on) => !on)}
            className={liveChipClass(liveFirst())}
          >
            Newest live first
          </button>
        </Box>
      </Show>
      <div
        ref={(el) => (gridEl = el)}
        data-testid="patterns-grid"
        onFocusIn={(event) => {
          const card = (event.target as HTMLElement | null)?.closest<HTMLElement>(
            "[data-window-card]",
          );
          setFocusKey(card?.dataset.windowCard ?? null);
        }}
        className="grid min-w-0 items-start gap-2 grid-cols-[repeat(auto-fill,minmax(min(310px,100%),1fr))]"
      >
        <Show when={rowWindow().top > 0}>
          <div
            aria-hidden="true"
            data-testid="patterns-grid-spacer-top"
            style={{ height: `${rowWindow().top}px`, "grid-column": "1 / -1" }}
          />
        </Show>
        <For each={windowedKeys()}>
          {(key) => {
            // Keeps the last hit while a row is being removed, so card effects
            // never read undefined during the `<For>` teardown.
            const hit = createMemo<PatternHitDTO | undefined>(
              (previous) => rows().byKey.get(key) ?? previous,
              undefined,
            );
            return (
              // Hover intent wrapper: the card itself stays presentational, and
              // mouseenter (not mousemove) fires once per card entry. The module
              // warm is shared with the dock; the data warm joins downstream.
              <Box
                role="group"
                aria-label={`${hit()!.symbol} ${hit()!.pattern_name}`}
                tabIndex={key === activeKey() ? 0 : -1}
                data-roving-card={key === activeKey() ? "true" : undefined}
                onKeyDown={(event: KeyboardEvent) => onCardKeyDown(event, key, hit()!)}
                className="flex min-w-0 flex-col [&>*]:flex-1 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
                data-window-card={key}
                data-testid={`patterns-card-intent-${hit()!.symbol}-${hit()!.pattern_id}`}
                onMouseEnter={() => {
                  dock.prefetchChartModule?.();
                  props.onChartPrefetch?.(hit()!.symbol);
                }}
              >
                <PatternCard
                  hit={hit()!}
                  live={liveScope()}
                  selected={isActive(hit()!)}
                  onClick={props.onSelect}
                  onExpand={props.onExpand}
                  onShowMembers={props.onShowMembers}
                  onSymbolOpen={props.onSymbolOpen}
                  onChartPrefetch={props.onChartPrefetch}
                />
              </Box>
            );
          }}
        </For>
        <Show when={rowWindow().bottom > 0}>
          <div
            aria-hidden="true"
            data-testid="patterns-grid-spacer-bottom"
            style={{ height: `${rowWindow().bottom}px`, "grid-column": "1 / -1" }}
          />
        </Show>
      </div>
    </Box>
  );
}
