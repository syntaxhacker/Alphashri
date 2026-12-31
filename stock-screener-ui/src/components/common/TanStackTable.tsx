import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { Button, Paper, ScrollArea, ToolbarRow, useDensity, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { EmptyState, ErrorAlert, InlineLoader } from "./states";
import { ColumnPicker } from "./ColumnPicker";
import { resolveColumnPrefs, useColumnPrefs } from "./table/columnPrefs";
import { getValue, useColumnViews } from "./table/columns";
import { renderGroupRow, renderHeader, renderRow, type TableRenderContext } from "./table/renderers";
import { useSorting } from "./table/sorting";
import type { CSSProperties, TableMetrics, TableMetricsPreset, TableProps } from "./table/types";
import { useRowWindow } from "./table/windowing";

export { computeVirtualWindow, DEFAULT_VIRTUAL_WINDOW_SIZE } from "./table/windowing";
export type { VirtualWindow, VirtualWindowInput } from "./table/windowing";

export { resolveColumnPrefs };
export type {
  ColumnPrefs,
  GroupHeaderInfo,
  ResolvedColumnPrefs,
  SortEntry,
  TableColumnDef,
  TableColumnMeta,
  TableMetrics,
  TableMetricsPreset,
  TableProps,
} from "./table/types";

/**
 * `default` is the new comfortable rhythm. `dense` is the explicit opt-in for
 * screener / market tables — those numbers are a contract, do not drift them.
 * `paper` preserves the trading tables' 23px rhythm through the wrapper.
 */
export const TABLE_METRICS: Record<TableMetricsPreset, TableMetrics> = {
  default: { rowHeight: 32, cellPadding: "8px 12px", fontSize: typeSize("micro"), headerFontSize: typeSize("micro") },
  comfortable: { rowHeight: 36, cellPadding: "10px 14px", fontSize: typeSize("micro"), headerFontSize: typeSize("micro") },
  dense: { rowHeight: 18, cellPadding: "1px 6px", fontSize: typeSize("micro"), headerFontSize: typeSize("micro") },
  paper: { rowHeight: 23, cellPadding: "2px 8px", fontSize: typeSize("micro"), headerFontSize: typeSize("micro") },
};

/** One arrow press moves the same element that owns focus and the region role. */
const TABLE_HSCROLL_STEP = 80;

/** Sticky header edge: the existing hairline plus a soft drop from the page ink. */
const STICKY_HEADER_SHADOW = `0 1px 0 0 var(--color-fin-border), 0 6px 8px -6px ${palette.alpha(palette.BG, 0.8)}`;

/**
 * Extra table states kept local to the component: the shared `TableProps`
 * contract is unchanged, so every existing caller compiles untouched.
 */
export interface TanStackTableStateProps {
  /** Error copy (`true` for the generic line) when the body could not load. */
  error?: boolean | string | Error;
  /** Retry action rendered beside the error. */
  onRetry?: () => void;
}

const GENERIC_TABLE_ERROR = "The request failed — retry, it is usually transient";

/**
 * Safe display text for an error prop. An `Error` contributes its message (or
 * its specific class name), never the useless `[object Object]`; unknown
 * objects without a message string fall through to the generic line.
 */
function formatTableError(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) {
    const message = value.message?.trim();
    if (message) return message;
    const name = value.name?.trim();
    return name && name !== "Error" ? name : "";
  }
  if (value && typeof value === "object") {
    const message = (value as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "";
}

/**
 * Near-bottom trigger for growing the row window. A scrollport that does not
 * overflow vertically has no bottom to reach, so it stays on the button path.
 */
export function shouldGrowRowWindow(
  metrics: { scrollTop: number; clientHeight: number; scrollHeight: number },
  hasMore: boolean,
  threshold = 0.9,
): boolean {
  if (!hasMore) return false;
  const { scrollTop, clientHeight, scrollHeight } = metrics;
  if (!(scrollHeight > 0) || !(clientHeight > 0) || scrollHeight <= clientHeight) return false;
  if (!Number.isFinite(scrollTop)) return false;
  return scrollTop + clientHeight >= scrollHeight * threshold;
}

function onTableScrollRegionKeyDown(event: KeyboardEvent) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  const region = event.currentTarget as HTMLElement;
  const target = event.target as HTMLElement | null;
  if (
    target &&
    target !== region &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return;
  }
  if (region.scrollWidth <= region.clientWidth) return;
  region.scrollLeft +=
    event.key === "ArrowRight" ? TABLE_HSCROLL_STEP : -TABLE_HSCROLL_STEP;
  event.preventDefault();
}

export function TanStackTable<T>(props: TableProps<T> & TanStackTableStateProps) {
  const densityApi = useDensity();
  const cols = useColumnPrefs(props);
  const isDense = () => props.dense ?? false;
  const isComfortable = () => densityApi.density() === "comfortable";
  const metrics = (): TableMetrics =>
    isDense()
      ? TABLE_METRICS.dense
      : props.metricsPreset
        ? TABLE_METRICS[props.metricsPreset]
        : isComfortable()
          ? TABLE_METRICS.comfortable
          : TABLE_METRICS.default;

  let tableEl: HTMLTableElement | undefined;
  createEffect(() => {
    const el = tableEl;
    if (!el) return;
    const m = metrics();
    el.style.setProperty("--tbl-row-h", `${m.rowHeight}px`);
    el.style.setProperty("--tbl-cell-pad", m.cellPadding);
    el.style.setProperty("--tbl-fs", `${m.fontSize}px`);
    // Re-derive on column changes so a newly mounted <th> (the renderer pins
    // its own inline size) picks up the same size as the cells it labels.
    const visibleIds = new Set(cols.visibleColumns().map((c) => String(c.id)));
    for (const th of el.querySelectorAll<HTMLElement>("thead th")) {
      if (visibleIds.has(th.id.replace("paper-tanstack-header-", ""))) {
        th.style.fontSize = `${m.headerFontSize}px`;
      }
      // Sticky headers need an edge that survives rows scrolling underneath:
      // the hairline plus a soft drop, both from existing tokens.
      th.style.boxShadow = props.stickyHeader ? STICKY_HEADER_SHADOW : "";
      // An inline shadow overrides the ring's box-shadow wholesale, so focus
      // hands the property to the ring and blur restores the sticky edge.
      th.onfocus = () => {
        th.style.boxShadow = "";
      };
      th.onblur = () => {
        th.style.boxShadow = props.stickyHeader ? STICKY_HEADER_SHADOW : "";
      };
    }
  });
  const sort = useSorting(props);
  const view = useColumnViews(props, {
    visibleColumns: cols.visibleColumns,
    sortedData: sort.sortedData,
  });
  // Declared metrics are a minimum (`height` on the cell): option-chain rows
  // render taller than the dense 18px metric. Spacer maths must use the
  // height rows actually render at, measured from the first mounted row and
  // falling back to the metric before layout (or in a headless DOM).
  const [measuredRowHeight, setMeasuredRowHeight] = createSignal(0);
  const effectiveRowHeight = () => {
    const measured = measuredRowHeight();
    return measured > 0 ? measured : metrics().rowHeight;
  };
  const win = useRowWindow(props, {
    sortedData: sort.sortedData,
    visibleColumns: cols.visibleColumns,
    sorting: sort.sorting,
    rowHeight: effectiveRowHeight,
  });

  // Roving tab stops: the table is two stops (one header cell, one body row)
  // instead of one per header and row. The stop is recorded on focus and
  // normalized from then on, so callers that own their own roving model
  // (PatternListView passes tabIndex through getRowAttributes) and tests that
  // address a specific row directly keep working before the first focus.
  const [activeHeaderId, setActiveHeaderId] = createSignal<string | null>(null);
  const sortableHeaderIds = createMemo(() =>
    cols
      .visibleColumns()
      .filter((col) => col.enableSorting !== false && sort.enableSorting())
      .map((col) => String(col.id)),
  );
  // Every header reads this while rendering its tab stop, so resolving it once
  // per header-set change keeps an N-column table at O(N) instead of scanning
  // the id list once per header (O(N²)).
  const effectiveHeaderId = createMemo<string | undefined>(() => {
    const ids = sortableHeaderIds();
    const active = activeHeaderId();
    return active !== null && ids.includes(active) ? active : ids[0];
  });
  const headerTabIndex = (id: string) =>
    activeHeaderId() === null || id === effectiveHeaderId() ? 0 : -1;

  const [activeRowIndex, setActiveRowIndex] = createSignal<number | null>(null);
  // A windowed body can unmount the active row; fall back to the first mounted
  // row so the table never loses its single row tab stop.
  const effectiveRowIndex = createMemo(() => {
    const active = activeRowIndex();
    let first = -1;
    let found = false;
    for (const item of win.visibleItems()) {
      if (item.kind !== "row") continue;
      const index = item.index();
      if (first < 0) first = index;
      if (index === active) {
        found = true;
        break;
      }
    }
    return found && active !== null ? active : first;
  });
  const rowTabIndex = (index: number) =>
    activeRowIndex() === null || index === effectiveRowIndex() ? 0 : -1;

  const ctx: TableRenderContext<T> = {
    props,
    visibleColumns: cols.visibleColumns,
    colCount: view.colCount,
    isNumeric: view.isNumeric,
    columnView: view.columnView,
    rowStyleBase: view.rowStyleBase,
    getValue,
    sorting: sort.sorting,
    enableSorting: sort.enableSorting,
    toggleSort: sort.toggleSort,
    isRowExpanded: win.isRowExpanded,
    toggleRow: win.toggleRow,
    isGroupExpanded: win.isGroupExpanded,
    toggleGroup: win.toggleGroup,
    rowTabIndex,
    onRowFocus: (index) => setActiveRowIndex(index),
    headerTabIndex,
    onHeaderFocus: (id) => setActiveHeaderId(id),
  };

  const errorMessage = () => {
    const text = formatTableError(props.error);
    return text || (props.error ? GENERIC_TABLE_ERROR : "");
  };
  const showError = () => !!props.error && props.data.length === 0;
  const showLoading = () => !props.error && props.loading && props.data.length === 0;
  const showEmpty = () => !props.error && !props.loading && props.data.length === 0;
  const emptyMessage = () => props.emptyMessage ?? "No data";

  let scrollEl: HTMLDivElement | undefined;
  let measureFrame = 0;
  const [overflowing, setOverflowing] = createSignal(false);
  const [atEnd, setAtEnd] = createSignal(false);

  // A consumer can deliberately move horizontal scrolling to an outer region
  // (SectorPage does this so focus and the scrolled node are the same element).
  // In that case this scrollport is `overflow: visible`; do not claim a region.
  // Resolving the computed style is a full style recalc, so it is cached and
  // only refreshed on mount/resize instead of on every scroll frame.
  let overflowMode: string | undefined;
  const refreshOverflowMode = (el: HTMLDivElement) => {
    let overflowX = el.style.overflowX || el.style.overflow || "auto";
    if (typeof getComputedStyle === "function") {
      const computed = getComputedStyle(el).overflowX;
      if (computed) overflowX = computed;
    }
    overflowMode = overflowX;
    return overflowX;
  };
  const resolveOverflowMode = (el: HTMLDivElement) => overflowMode ?? refreshOverflowMode(el);

  const measureScroll = () => {
    const el = scrollEl;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const overflowX = resolveOverflowMode(el);
    const scrollsHorizontally = overflowX === "auto" || overflowX === "scroll" || overflowX === "overlay";
    // `scrollbar-gutter: stable` (and a real vertical scrollbar) reserves width
    // that scrollWidth counts but the user cannot scroll horizontally. Without
    // this allowance every table with a gutter showed a permanent "Scroll →".
    const reserved = Math.max(0, el.offsetWidth - el.clientWidth);
    const overflows = max > reserved + 2 && scrollsHorizontally;
    setOverflowing(overflows);
    // Chromium clamps scrollLeft to scrollWidth - offsetWidth (the gutter is not
    // scrollable), so the old max - 2 check left "← Older" unreachable.
    const maxScrollLeft = Math.max(0, max - reserved);
    setAtEnd(!overflows || el.scrollLeft >= maxScrollLeft - 2);
    if (win.isVirtual()) {
      win.setViewport(el.scrollTop, el.clientHeight);
      const row = el.querySelector<HTMLElement>('tbody tr[data-row="stock"]');
      const h = row?.getBoundingClientRect().height ?? 0;
      if (h > 0 && Math.abs(h - measuredRowHeight()) >= 1) setMeasuredRowHeight(h);
    }
  };

  const scheduleScrollMeasure = () => {
    if (measureFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      measureScroll();
      return;
    }
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      measureScroll();
    });
  };

  // A reshaped row set (filter/sort/columns) restarts a virtualized table at
  // the top, like the append window collapsing to its first page did.
  createEffect(
    on(win.windowResetKey, () => {
      if (!win.isVirtual()) return;
      const el = scrollEl;
      if (!el) return;
      el.scrollTop = 0;
      win.setViewport(0, el.clientHeight);
    }, { defer: true }),
  );

  // A caller-driven focus index outside the viewport scrolls its row into
  // view; the scroll then drives the slice. Rows already visible never yank.
  createEffect(
    on(
      () => props.focusIndex,
      (idx) => {
        if (idx === undefined || !win.isVirtual()) return;
        const el = scrollEl;
        if (!el || !Number.isFinite(idx) || idx < 0 || idx >= props.data.length) return;
        const rh = effectiveRowHeight();
        const rowTop = idx * rh;
        if (rowTop >= el.scrollTop + el.clientHeight || rowTop + rh <= el.scrollTop) {
          el.scrollTop = Math.max(0, rowTop - el.clientHeight / 2);
        }
      },
      { defer: true },
    ),
  );

  const onTableScroll = () => {
    scheduleScrollMeasure();
    if (win.isVirtual()) return;
    const size = props.rowWindowSize;
    if (!(typeof size === "number" && Number.isFinite(size) && size > 0)) return;
    if (win.hiddenCount() <= 0) return;
    const el = scrollEl;
    if (!el) return;
    // One page per scroll event: layout must catch up before re-measuring,
    // and loadMore caps growth at the full row set.
    if (shouldGrowRowWindow(el, true)) win.loadMore();
  };

  const scrollRegionLabel = () =>
    props.scrollRegionLabel ??
    (props.ariaLabel
      ? `${props.ariaLabel} — scroll sideways for all columns`
      : "Data table — scroll sideways for all columns");

  onMount(() => {
    const el = scrollEl;
    if (!el) return;
    const refreshAndMeasure = () => {
      // Layout changed, so the resolved overflow could have too (e.g. a
      // responsive class moving horizontal scrolling to an outer region).
      overflowMode = undefined;
      scheduleScrollMeasure();
    };
    const resize =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(refreshAndMeasure) : null;
    resize?.observe(el);
    const table = el.querySelector("table");
    if (table) resize?.observe(table);
    const onWindowResize = () => refreshAndMeasure();
    window.addEventListener("resize", onWindowResize);
    scheduleScrollMeasure();
    onCleanup(() => {
      resize?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      if (measureFrame !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(measureFrame);
      }
      measureFrame = 0;
    });
  });

  const tableScroll = (
    <>
      <Show when={props.enableColumnControls}>
        <ToolbarRow
          justify="flex-end"
          wrap={false}
          className="px-2 shrink-0 border-b border-fin-border bg-fin-surface"
          style={{ height: "26px" }}
          data-testid="table-column-controls"
        >
          <ColumnPicker
            items={cols.columnPickerItems()}
            tableId={props.tableId}
            onMove={cols.moveColumnPref}
            onToggle={cols.toggleColumnPref}
            onReset={cols.resetColumnPrefs}
          />
        </ToolbarRow>
      </Show>
      <Show when={overflowing()}>
        <div
          data-testid={props.dataTestId ? `${props.dataTestId}-scroll-hint` : "table-scroll-hint"}
          aria-hidden="true"
          class="flex h-[16px] shrink-0 items-center justify-end border-b border-fin-border bg-fin-surface px-2 text-ui-micro text-fin-text-muted"
        >
          {atEnd() ? (props.scrollHints?.end ?? "← Older") : (props.scrollHints?.start ?? "Scroll →")}
        </div>
      </Show>
      <Show when={props.error && props.data.length > 0}>
        <ToolbarRow
          justify="space-between"
          wrap={false}
          className="shrink-0 border-b border-fin-border bg-fin-surface px-2 text-ui-micro text-fin-negative"
          style={{ gap: "8px", "min-height": "22px" }}
          data-testid="table-error-strip"
        >
          <span class="min-w-0 truncate" title={errorMessage()}>
            {errorMessage()}
          </span>
          <Show when={props.onRetry}>
            <Button size="xs" variant="subtle" color="error" onClick={props.onRetry}>
              Retry
            </Button>
          </Show>
        </ToolbarRow>
      </Show>
      <ScrollArea
        ref={(el: HTMLDivElement | undefined) => {
          scrollEl = el;
          overflowMode = undefined;
        }}
        className="paper-tanstack-scroll"
        style={{ flex: 1, "min-height": "0px", overflow: "auto", display: "flex", "flex-direction": "column", "background-color": "var(--color-fin-surface)" }}
        role={overflowing() ? "region" : undefined}
        tabIndex={overflowing() ? 0 : undefined}
        aria-label={overflowing() ? scrollRegionLabel() : undefined}
        data-scroll={overflowing() ? "horizontal" : undefined}
        onScroll={onTableScroll}
        onKeyDown={onTableScrollRegionKeyDown}
      >
        <table
          ref={(el: HTMLTableElement) => (tableEl = el)}
          data-testid={props.dataTestId}
          aria-label={props.ariaLabel}
          aria-busy={props.loading ? "true" : undefined}
          id={props.dataTestId ? `paper-tanstack-table-${props.dataTestId}` : undefined}
          style={view.tableStyle()}
          className={view.tableClassName()}
        >
        <thead>
          <tr>
            <For each={cols.visibleColumns()}>{(col) => renderHeader(col, ctx)}</For>
          </tr>
        </thead>
        <tbody>
          <Show
            when={showError()}
            fallback={
              <Show
                when={showLoading()}
                fallback={
                  <Show
                    when={showEmpty()}
                    fallback={(
                      <>
                        <Show when={win.topSpacerHeight() > 0}>
                          <tr aria-hidden="true" data-testid="table-spacer-top" className="paper-tanstack-spacer">
                            <td colSpan={view.colCount()} style={{ height: `${win.topSpacerHeight()}px`, padding: "0px", border: "none" }} />
                          </tr>
                        </Show>
                        <For each={win.visibleItems()}>{(item) => {
                          if (item.kind === "group") return renderGroupRow(item, ctx);
                          return renderRow(item, ctx);
                        }}</For>
                        <Show when={win.bottomSpacerHeight() > 0}>
                          <tr aria-hidden="true" data-testid="table-spacer-bottom" className="paper-tanstack-spacer">
                            <td colSpan={view.colCount()} style={{ height: `${win.bottomSpacerHeight()}px`, padding: "0px", border: "none" }} />
                          </tr>
                        </Show>
                      </>
                    )}
                  >
                    <tr>
                      <td colSpan={view.colCount()}>
                        <EmptyState
                          data-testid="table-empty-state"
                          layout={overflowing() ? "row" : "stack"}
                          title={emptyMessage()}
                          icon={props.emptyIcon}
                          action={props.emptyAction}
                          // A wide table centres its copy outside the scrollport.
                          // When the table overflows, anchor the copy to the
                          // visible edge so no line is cut off at 390px.
                          className={overflowing() ? "text-left" : "py-2"}
                        />
                      </td>
                    </tr>
                  </Show>
                }
              >
                <tr>
                  <td colSpan={view.colCount()} aria-busy="true">
                    <InlineLoader data-testid="table-loading-state" size="sm" message={props.loadingMessage} />
                  </td>
                </tr>
              </Show>
            }
          >
            <tr>
              <td colSpan={view.colCount()} class="p-2">
                <ErrorAlert
                  data-testid="table-error-state"
                  title="Could not load"
                  message={errorMessage()}
                  withRetry={!!props.onRetry}
                  onRetry={props.onRetry}
                  className="mb-0"
                />
              </td>
            </tr>
          </Show>
        </tbody>
      </table>
      </ScrollArea>
      <Show when={win.hiddenCount() > 0 && !win.isVirtual()}>
        <div
          class="flex items-center justify-between gap-2 px-2 min-h-[22px] shrink-0 border-t border-fin-border text-ui-micro text-fin-text-muted font-mono tabular-nums"
          data-testid="table-window-footer"
        >
          <span
            class="min-w-0 truncate"
            title={`showing ${win.visibleItems().length} of ${win.bodyItems().length} · ${win.hiddenCount()} not rendered`}
          >
            showing {win.visibleItems().length} of {win.bodyItems().length} · {win.hiddenCount()} not rendered
          </span>
          <Button
            size="xs"
            variant="subtle"
            data-testid="table-load-more"
            style={{ height: "20px" }}
            className="shrink-0"
            onClick={win.loadMore}
          >
            Load more
          </Button>
        </div>
      </Show>
    </>
  );

  if (props.bare) return tableScroll;

  const containerStyle: CSSProperties = {
    display: "flex",
    "flex-direction": "column",
    overflow: "hidden",
    "border-radius": "2px",
    border: "1px solid var(--color-fin-border)",
    "background-color": "var(--color-fin-surface)",
    "max-height": props.fillContainer ? undefined : "65vh",
    "min-height": props.fillContainer ? 0 : "200px",
    flex: props.fillContainer ? "1 1 0%" : undefined,
  };

  return (
    <Paper
      className={`paper-tanstack-container ${props.className || ""}`}
      id={props.dataTestId ? `paper-tanstack-${props.dataTestId}` : undefined}
      style={containerStyle}
    >
      {tableScroll}
    </Paper>
  );
}
