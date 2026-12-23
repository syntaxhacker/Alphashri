import { For, Show, createMemo, type Accessor, type JSX } from "solid-js";
import { Box, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { FOCUS_RING_INSET } from "@/ui/selection";
import { getColumnWidth, getColumnMeta } from "./columns";
import type {
  ColumnView,
  CSSProperties,
  GroupSlot,
  RowSlot,
  SortEntry,
  TableColumnDef,
  TableProps,
} from "./types";

const INTERACTIVE_SELECTOR =
  "button, a, input, select, textarea, [contenteditable='true'], [role='button'], [role='link']";

/** Row/header key activation must not swallow Enter/Space on a nested control. */
function isInteractiveTarget(event: Event): boolean {
  const target = event.target as HTMLElement | null;
  return !!target && typeof target.closest === "function" && !!target.closest(INTERACTIVE_SELECTOR);
}

function handleActivationKey(event: KeyboardEvent, activate: () => void): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  if (isInteractiveTarget(event)) return;
  event.preventDefault();
  activate();
}

const ROVING_ROW_SELECTOR = 'tbody tr[data-row="stock"]';
/** Every sortable header carries a tabindex, active or not (0 / -1). */
const ROVING_HEADER_SELECTOR = "thead th[tabindex]";
const ROW_NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);
const HEADER_NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

/**
 * Move focus inside one roving group (body rows or header cells). The focused
 * element is the source, so the target comes from the live DOM and a windowed
 * body only ever navigates rows that are actually mounted.
 */
function moveRovingFocus(event: KeyboardEvent, scope: ParentNode | null, selector: string): boolean {
  if (!scope) return false;
  const current = event.currentTarget as HTMLElement;
  const items = Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter(
    // A zero-width column is still rendered with a tabindex but cannot focus.
    (el) => el.style.display !== "none",
  );
  const index = items.indexOf(current);
  if (index < 0) return false;
  const key = event.key;
  const forward = key === "ArrowDown" || key === "ArrowRight";
  const next = key === "Home" ? 0 : key === "End" ? items.length - 1 : index + (forward ? 1 : -1);
  event.preventDefault();
  if (next === index || next < 0 || next >= items.length) return true;
  items[next].focus();
  return true;
}

export interface TableRenderContext<T> {
  props: TableProps<T>;
  visibleColumns: Accessor<TableColumnDef<T>[]>;
  colCount: () => number;
  isNumeric: (id: string) => boolean;
  columnView: (id: string) => ColumnView;
  rowStyleBase: (row: T) => CSSProperties;
  getValue: (row: T, col: TableColumnDef<T>) => unknown;
  sorting: Accessor<SortEntry[]>;
  enableSorting: Accessor<boolean>;
  toggleSort: (id: string) => void;
  isRowExpanded: (row: T, index: number) => boolean;
  toggleRow: (row: T, index: number) => void;
  isGroupExpanded: (value: unknown) => boolean;
  toggleGroup: (value: unknown) => void;
  /** Roving tab stop for clickable body rows; omitted keeps every row tabbable. */
  rowTabIndex?: (index: number) => number | undefined;
  /** Records the row that owns the roving tab stop once it receives focus. */
  onRowFocus?: (index: number) => void;
  /** Roving tab stop for sortable headers; omitted keeps every sorter tabbable. */
  headerTabIndex?: (id: string) => number | undefined;
  /** Records the header that owns the roving tab stop once it receives focus. */
  onHeaderFocus?: (id: string) => void;
}

export function renderHeader<T>(col: TableColumnDef<T>, ctx: TableRenderContext<T>): JSX.Element {
  const width = getColumnWidth(col);
  const sortable = () => col.enableSorting !== false && ctx.enableSorting();
  // Only the primary sorter is announced. Secondary entries still break ties
  // in sortedData, but marking every entry read as competing sorts after a
  // restore/reset left several headers claiming the one ordering.
  const sortDir = () => {
    const primary = ctx.sorting()[0];
    return primary?.id === col.id ? primary : undefined;
  };
  const isSorted = () => sortDir() !== undefined;
  const ariaSort = () => {
    if (!sortable()) return undefined;
    if (!isSorted()) return "none";
    return sortDir()?.desc ? "descending" : "ascending";
  };
  const headerStyle = (): CSSProperties => ({
    padding: width === 0 ? "0" : "var(--tbl-cell-pad, 2px 8px)",
    height: "var(--tbl-row-h, 23px)",
    "font-size": `${typeSize("micro")}px`,
    "font-family": palette.MONO,
    "line-height": "1.2",
    "font-weight": 700,
    "letter-spacing": "0.07em",
    "text-transform": "uppercase",
    "font-variant-numeric": "tabular-nums",
    "white-space": "nowrap",
    "vertical-align": "middle",
    "user-select": "none",
    color: "var(--color-fin-primary)",
    "border-bottom": "1px solid var(--color-fin-border)",
    width: width !== undefined ? `${width}px` : undefined,
    display: width === 0 ? "none" : undefined,
    "text-align": getColumnMeta(col).align ?? (ctx.isNumeric(col.id) ? "right" : "left"),
    "cursor": sortable() ? "pointer" : "default",
    position: ctx.props.stickyHeader ? "sticky" : undefined,
    top: ctx.props.stickyHeader ? 0 : undefined,
    "z-index": ctx.props.stickyHeader ? 1 : undefined,
    "background-color": ctx.props.stickyHeader ? "var(--color-fin-surface-alt)" : undefined,
  });
  const h = col.header;
  const content = typeof h === "function" ? h({ column: col }) : h != null ? <span>{h}</span> : <span>{col.id}</span>;
  const id = String(col.id);
  const tabIndex = () => (sortable() ? (ctx.headerTabIndex?.(id) ?? 0) : undefined);
  return (
    <th
      className={`paper-tanstack-header-cell ${FOCUS_RING_INSET}`}
      id={`paper-tanstack-header-${id}`}
      style={headerStyle()}
      tabIndex={tabIndex()}
      aria-sort={ariaSort()}
      onFocus={sortable() ? () => ctx.onHeaderFocus?.(id) : undefined}
      onClick={(event) => {
        if (isInteractiveTarget(event)) return;
        if (!sortable()) return;
        ctx.onHeaderFocus?.(id);
        ctx.toggleSort(id);
      }}
      onKeyDown={sortable() ? (event: KeyboardEvent) => {
        if (HEADER_NAV_KEYS.has(event.key) && !isInteractiveTarget(event)) {
          const thead = (event.currentTarget as HTMLElement).closest("thead");
          if (moveRovingFocus(event, thead, ROVING_HEADER_SELECTOR)) {
            // The header owns Left/Right; the scroll region must not also scroll.
            event.stopPropagation();
            return;
          }
        }
        handleActivationKey(event, () => ctx.toggleSort(id));
      } : undefined}
    >
      {content}
      {isSorted() && (sortDir()?.desc ? " ▼" : " ▲")}
    </th>
  );
}

export function renderSubRow<T>(
  row: Accessor<T>,
  index: Accessor<number>,
  ctx: TableRenderContext<T>,
): JSX.Element {
  const shows = () => ctx.props.renderSubComponent != null && ctx.props.getRowCanExpand?.(row()) === true;
  return (
    <Show when={shows() && ctx.isRowExpanded(row(), index())}>
      <tr className="paper-tanstack-expanded-row">
        <td colSpan={ctx.colCount()} style={{ padding: "0px", "border-bottom": "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface-alt)" }}>
          {ctx.props.renderSubComponent?.(row())}
        </td>
      </tr>
    </Show>
  );
}

export function renderRow<T>(item: RowSlot<T>, ctx: TableRenderContext<T>): JSX.Element {
  // `frame()` is read inside every reactive position below, never captured as
  // a value — that is what lets a stable slot re-render its cells instead of
  // its host element being rebuilt. `index` is its own signal: a reorder moves
  // rows without changing their content, so only index readers update.
  const frame = item.frame;
  const row = () => frame().row;
  const index = item.index;
  const k = item.key;
  const rowAttrs = createMemo(() => ctx.props.getRowAttributes?.(row(), index()) ?? {});
  // A caller that supplies its own tabIndex owns its roving model (the pattern
  // list does); the shared arrow handler must stay out of its way.
  const callerOwnsTabStop = () => rowAttrs().tabIndex !== undefined;
  const tabIndex = () => {
    if (!ctx.props.onRowClick) return undefined;
    if (callerOwnsTabStop()) return undefined;
    return ctx.rowTabIndex?.(index()) ?? 0;
  };
  const onKeyDown = ctx.props.onRowClick
    ? (event: KeyboardEvent) => {
        if (!callerOwnsTabStop() && ROW_NAV_KEYS.has(event.key) && !isInteractiveTarget(event)) {
          const table = (event.currentTarget as HTMLElement).closest("table");
          if (moveRovingFocus(event, table, ROVING_ROW_SELECTOR)) {
            // A container-level row navigator (trade history) must not move twice.
            event.stopPropagation();
            return;
          }
        }
        handleActivationKey(event, () => ctx.props.onRowClick!(row()));
      }
    : undefined;
  return (
    <>
      <tr
        style={{ ...ctx.rowStyleBase(row()) }}
        onClick={(event) => {
          if (isInteractiveTarget(event)) return;
          if (ctx.props.onRowClick && !callerOwnsTabStop()) ctx.onRowFocus?.(index());
          ctx.props.onRowClick?.(row());
        }}
        onKeyDown={onKeyDown}
        onFocus={ctx.props.onRowClick && !callerOwnsTabStop() ? () => ctx.onRowFocus?.(index()) : undefined}
        tabIndex={tabIndex()}
        className={ctx.props.getRowClassName?.(row())}
        data-testid={ctx.props.getRowTestId?.(row(), index())}
        {...rowAttrs()}
        data-clickable={ctx.props.onRowClick ? "true" : undefined}
        data-row="stock"
      >
        <For each={ctx.visibleColumns()}>{(col) => {
          const view = () => ctx.columnView(col.id);
          const cell = () => {
            const r = row();
            return col.cell
              ? col.cell({
                  row: {
                    original: r,
                    // Lazy getter: a cell that reads the index still tracks it,
                    // but the common cell reads only row fields, so an index
                    // shift (insert/reorder above it) no longer rebuilds it.
                    get index() {
                      return index();
                    },
                    isExpanded: () => ctx.isRowExpanded(r, index()),
                    toggle: () => ctx.toggleRow(r, index()),
                  },
                  column: col,
                })
              : <span>{String(ctx.getValue(r, col))}</span>;
          };
          return (
            <Box
              component="td"
              className={view().cellClass}
              id={`paper-tanstack-cell-${String(col.id)}-${k}`}
              style={view().cellStyle}
            >
              {cell()}
            </Box>
          );
        }}</For>
      </tr>
      {renderSubRow(row, index, ctx)}
    </>
  );
}

export function renderGroupRow<T>(item: GroupSlot<T>, ctx: TableRenderContext<T>): JSX.Element {
  const frame = item.frame;
  const expanded = () => ctx.isGroupExpanded(frame().value);
  return (
    <tr
      data-testid={ctx.props.getGroupRowTestId?.(frame().value)}
      onClick={(event) => { if (isInteractiveTarget(event)) return; ctx.toggleGroup(frame().value); }}
      onKeyDown={(event: KeyboardEvent) => {
        handleActivationKey(event, () => ctx.toggleGroup(frame().value));
      }}
      tabIndex={0}
      aria-expanded={expanded()}
      style={{ "cursor": "pointer" }}
      className="paper-tanstack-group-row"
    >
      <Box component="td" colSpan={ctx.colCount()} style={{ padding: "0px", border: "none", "background-color": "inherit" }}>
        {ctx.props.renderGroupHeader?.({
          value: frame().value,
          rows: frame().rows,
          isExpanded: expanded,
          toggle: () => ctx.toggleGroup(frame().value),
        })}
      </Box>
    </tr>
  );
}
