import { createEffect, createMemo, createSignal, on, untrack, type Accessor } from "solid-js";
import { getValue } from "./columns";
import type {
  BodySlot,
  GroupFrame,
  GroupSlot,
  RowFrame,
  RowSlot,
  SortEntry,
  TableColumnDef,
  TableProps,
} from "./types";

// Live ticks replace row objects wholesale. Comparing flat fields lets an
// unchanged row keep its wrapper while a changed row is remounted.
function shallowEqualValues(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== "object" || typeof b !== "object") return false;
  const aKeys = Object.keys(a as object);
  if (aKeys.length !== Object.keys(b as object).length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if ((a as Record<string, unknown>)[key] !== (b as Record<string, unknown>)[key]) return false;
  }
  return true;
}

/**
 * The subset of `Set<string>` the slot-key disambiguation needs. A virtual
 * window reads the replayed prefix read-only and records its own keys in a
 * small per-window set, so the prefix is never polluted by materialization.
 */
interface KeySeen {
  has: (key: string) => boolean;
  add: (key: string) => void;
}

export interface RowWindow<T> {
  bodyItems: Accessor<BodySlot<T>[]>;
  visibleItems: Accessor<BodySlot<T>[]>;
  hiddenCount: Accessor<number>;
  loadMore: () => void;
  isGroupExpanded: (value: unknown) => boolean;
  isRowExpanded: (row: T, index: number) => boolean;
  toggleGroup: (value: unknown) => void;
  toggleRow: (row: T, index: number) => void;
  rowKey: (row: T, index: number) => string;
  /** True windowing is active (opt-in `virtualize`, no grouping/sub-rows). */
  isVirtual: Accessor<boolean>;
  /** First mounted body index while virtualizing (0 otherwise). */
  startIndex: Accessor<number>;
  topSpacerHeight: Accessor<number>;
  bottomSpacerHeight: Accessor<number>;
  setViewport: (scrollTop: number, clientHeight: number) => void;
  windowResetKey: Accessor<string>;
}

/** Mounted-row budget used when `virtualize` is set without `rowWindowSize`. */
export const DEFAULT_VIRTUAL_WINDOW_SIZE = 100;

export interface VirtualWindowInput {
  total: number;
  scrollTop: number;
  clientHeight: number;
  rowHeight: number;
  windowSize: number;
  overscan?: number;
  focusIndex?: number | null;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
}

/**
 * Slice math for true windowing. `windowSize` is the mounted-row budget
 * including overscan; the slice follows `scrollTop` row-by-row, so a steady
 * scroll mounts/unmounts a few rows per frame instead of a page at a time.
 * The budget is a floor, not a ceiling, when the viewport itself is taller
 * than it — a slice smaller than the viewport would blank visible rows.
 * An invalid `rowHeight` falls back to the full range (no spacers): spacer
 * maths on a guessed height is worse than mounting everything.
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const total = Number.isFinite(input.total) ? Math.max(0, Math.floor(input.total)) : 0;
  const rowHeight = input.rowHeight;
  if (total === 0) return { startIndex: 0, endIndex: 0, topSpacerHeight: 0, bottomSpacerHeight: 0 };
  if (!(Number.isFinite(rowHeight) && rowHeight > 0)) {
    return { startIndex: 0, endIndex: total, topSpacerHeight: 0, bottomSpacerHeight: 0 };
  }
  const visibleCount =
    Number.isFinite(input.clientHeight) && input.clientHeight > 0
      ? Math.ceil(input.clientHeight / rowHeight)
      : 0;
  const budget =
    Number.isFinite(input.windowSize) && input.windowSize > 0
      ? Math.floor(input.windowSize)
      : DEFAULT_VIRTUAL_WINDOW_SIZE;
  const size = Math.min(total, Math.max(budget, visibleCount));
  const overscan =
    input.overscan !== undefined && Number.isFinite(input.overscan)
      ? Math.max(0, Math.floor(input.overscan))
      : Math.max(0, Math.floor((size - visibleCount) / 2));
  const scrollTop = Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0;
  const firstVisible = Math.floor(scrollTop / rowHeight);
  const maxStart = Math.max(0, total - size);
  let start = Math.min(Math.max(firstVisible - overscan, 0), maxStart);
  let end = Math.min(total, start + size);
  const focus = input.focusIndex;
  if (focus !== undefined && focus !== null && Number.isFinite(focus)) {
    const f = Math.min(Math.max(Math.floor(focus), 0), total - 1);
    if (f < start) {
      start = f;
      end = Math.min(total, start + size);
    } else if (f >= end) {
      end = f + 1;
      start = Math.max(0, end - size);
    }
  }
  return {
    startIndex: start,
    endIndex: end,
    topSpacerHeight: start * rowHeight,
    bottomSpacerHeight: (total - end) * rowHeight,
  };
}

/** Stable row/group slots plus the mounted-window bookkeeping. */
export function useRowWindow<T>(
  props: TableProps<T>,
  deps: {
    sortedData: Accessor<T[]>;
    visibleColumns: Accessor<TableColumnDef<T>[]>;
    sorting: Accessor<SortEntry[]>;
    /** Declared (or measured) fixed row height for spacer maths. */
    rowHeight?: Accessor<number>;
  },
): RowWindow<T> {
  const groups = createMemo(() => {
    if (!props.enableGrouping || !props.grouping?.length) return null;
    const col = props.columns.find((c) => c.id === props.grouping![0]);
    const result: GroupFrame<T>[] = [];
    let cur: GroupFrame<T> | null = null;
    let base = 0;
    for (const row of deps.sortedData()) {
      const v = col ? getValue(row, col) : (row as any)[props.grouping![0]];
      if (cur === null || String(cur.value) !== String(v)) {
        cur = { value: v, rows: [], baseIndex: base };
        result.push(cur);
      }
      cur.rows.push(row);
      base++;
    }
    return result;
  });

  const rowKey = (row: T, index: number) => {
    const key = props.getRowKey?.(row, index) ?? props.getRowTestId?.(row, index);
    return key != null ? String(key) : String(index);
  };

  // Expanded map keys default to `columnId:value` (TanStack's grouping state);
  // callers with persisted raw-value keys can override via getGroupKey.
  const groupKey = (value: unknown) =>
    props.getGroupKey?.(value) ?? `${props.grouping?.[0] ?? ""}:${String(value)}`;

  // TanStack rebuilds every row object on each data change, and `<For>` keys by
  // reference — so one filter click disposed and re-created all mounted rows
  // (~450 ms at 80 rows x 14 columns, dominated by mergeProps/splitProps/
  // cleanNode). A slot is the stable identity `<For>` keys on: it owns the
  // current frame and its cells read it reactively, so an unchanged key keeps
  // its `<tr>` and only cells that read a changed field update.
  const rowSlots = new Map<string, RowSlot<T>>();
  const groupSlots = new Map<string, GroupSlot<T>>();

  const sameRowFrame = (a: RowFrame<T>, b: RowFrame<T>) => a.row === b.row;
  const sameGroupFrame = (a: GroupFrame<T>, b: GroupFrame<T>) =>
    a.value === b.value && a.rows === b.rows && a.baseIndex === b.baseIndex;

  const ensureRowSlot = (row: T, index: number, seen: KeySeen): RowSlot<T> => {
    const base = rowKey(row, index);
    // A consumer that returns one test id for many rows must not collapse them
    // into a single slot (the OI table did: "nifty-strike-row" for every strike).
    const key = seen.has(base) ? `${base}#${index}` : base;
    seen.add(key);
    const existing = rowSlots.get(key);
    // Reading a frame must not become a dependency of the item-building memo:
    // it writes those same signals below, which made the memo invalidate
    // itself and run a second time over the whole row set.
    if (existing && props.remountChangedRows) {
      const prev = untrack(existing.frame);
      if (shallowEqualValues(prev.row, row)) {
        // Same values at a new address: keep the mounted row. An index move is
        // not a content change, so it updates the index signal only.
        if (untrack(existing.index) !== index) existing.setIndex(index);
        return existing;
      }
      // A new slot is a new `<For>` item, so only the changed row remounts.
    } else if (existing) {
      // The frame signal already dedupes equal rows; skip the allocation and
      // the write when the row did not move (a scroll step re-ensures every
      // mounted row with the same row/index).
      const prev = untrack(existing.frame);
      if (prev.row !== row) existing.set({ row });
      // Index lives in its own signal: reorders update it without touching
      // the row frame, so unchanged cells are not rebuilt.
      if (untrack(existing.index) !== index) existing.setIndex(index);
      return existing;
    }
    const [frame, set] = createSignal<RowFrame<T>>({ row }, { equals: sameRowFrame });
    const [rowIndex, setRowIndex] = createSignal(index);
    const slot: RowSlot<T> = { kind: "row", key, frame, set, index: rowIndex, setIndex: setRowIndex };
    rowSlots.set(key, slot);
    return slot;
  };

  const ensureGroupSlot = (value: unknown, rows: T[], baseIndex: number): GroupSlot<T> => {
    const key = groupKey(value);
    const existing = groupSlots.get(key);
    if (existing) {
      existing.set({ value, rows, baseIndex });
      return existing;
    }
    const [frame, set] = createSignal<GroupFrame<T>>({ value, rows, baseIndex }, { equals: sameGroupFrame });
    const slot: GroupSlot<T> = { kind: "group", key, frame, set };
    groupSlots.set(key, slot);
    return slot;
  };

  // Keeps the registry bounded by the live row set. Deleting a slot only costs a
  // re-mount for a row that is about to unmount anyway.
  const pruneSlots = (items: BodySlot<T>[]) => {
    if (rowSlots.size > items.length * 2 + 64) {
      const live = new Set(items.map((item) => `${item.kind}:${item.key}`));
      for (const key of rowSlots.keys()) if (!live.has(`row:${key}`)) rowSlots.delete(key);
      for (const key of groupSlots.keys()) if (!live.has(`group:${key}`)) groupSlots.delete(key);
    }
  };

  const [expandedGroups, setExpandedGroups] = createSignal<Record<string, boolean>>({});
  const [expandedRows, setExpandedRows] = createSignal<Record<string, boolean>>({});

  const isGroupExpanded = (value: unknown) => {
    const map = expandedGroups();
    const k = groupKey(value);
    if (k in map) return map[k];
    return props.initialState?.expanded?.[k] ?? props.defaultGroupExpanded ?? false;
  };

  const isRowExpanded = (row: T, index: number) => {
    const map = expandedRows();
    const k = rowKey(row, index);
    if (k in map) return map[k];
    return props.initialState?.expanded?.[k] ?? false;
  };

  const toggleGroup = (value: unknown) => {
    const k = groupKey(value);
    setExpandedGroups((prev) => ({ ...prev, [k]: !isGroupExpanded(value) }));
  };

  const toggleRow = (row: T, index: number) => {
    const k = rowKey(row, index);
    setExpandedRows((prev) => ({ ...prev, [k]: !isRowExpanded(row, index) }));
  };

  // True windowing is opt-in and only sound for fixed-height rows: grouping
  // headers and expanded sub-rows have no fixed height, so those tables keep
  // the append behaviour even if a caller asks for `virtualize`.
  const isVirtual = () =>
    props.virtualize === true && !props.enableGrouping && !props.renderSubComponent;

  const bodyItems = createMemo(() => {
    // While virtualizing, the sliced path owns the body. Returning early (before
    // reading the rows) also drops this memo's data dependency: Solid recomputes
    // memos eagerly even when nothing reads them, so the full walk would still
    // run on every tick for a 5,000-row table.
    if (isVirtual()) return [];
    const items: BodySlot<T>[] = [];
    const seen = new Set<string>();
    const grps = groups();
    if (grps) {
      for (const g of grps) {
        items.push(ensureGroupSlot(g.value, g.rows, g.baseIndex));
        if (isGroupExpanded(g.value)) {
          for (let i = 0; i < g.rows.length; i++) {
            items.push(ensureRowSlot(g.rows[i], g.baseIndex + i, seen));
          }
        }
      }
    } else {
      const rows = deps.sortedData();
      for (let i = 0; i < rows.length; i++) items.push(ensureRowSlot(rows[i], i, seen));
    }
    pruneSlots(items);
    return items;
  });

  const windowBase = () => {
    const size = props.rowWindowSize;
    return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : Number.POSITIVE_INFINITY;
  };
  // `rowWindowSize` seeds the window; it is not a hard cap. `Load more` grows
  // this signal by one page until the whole set is mounted.
  const [visibleCount, setVisibleCount] = createSignal(windowBase());

  // Collapse back to one page only when the *row set* is reshaped. A live
  // table hands us a fresh `data` array on every snapshot poll with the same
  // rows; reacting to that identity would yank a "Load more" window back to
  // one page. The memo turns the set-shaping inputs into a stable string so a
  // same-length replacement is deduped (Solid memos compare with `===`) and
  // `on(..., { defer: true })` preserves the lazy initial window.
  const windowResetKey = createMemo(() =>
    JSON.stringify([
      props.data.length,
      deps.sorting().map((s) => [s.id, s.desc]),
      deps.visibleColumns().map((c) => c.id),
      windowBase(),
    ]),
  );
  const [viewportScrollTop, setViewportScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const setViewport = (scrollTop: number, clientHeight: number) => {
    setViewportScrollTop(Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0);
    setViewportHeight(Number.isFinite(clientHeight) ? Math.max(0, clientHeight) : 0);
  };

  // Length only: a data tick replaces the rows array but keeps the count, and
  // the numeric memo then does not invalidate the window slice below.
  const rowCount = createMemo(() => deps.sortedData().length);
  const virtualWindow = createMemo(() =>
    computeVirtualWindow({
      // The sliced path never needs the materialized slot list: its length is
      // the row count. Reading bodyItems() here would rebuild every slot.
      total: isVirtual() ? rowCount() : bodyItems().length,
      scrollTop: viewportScrollTop(),
      clientHeight: viewportHeight(),
      rowHeight: deps.rowHeight?.() ?? 0,
      windowSize: Number.isFinite(windowBase()) ? windowBase() : DEFAULT_VIRTUAL_WINDOW_SIZE,
      focusIndex: props.focusIndex ?? null,
    }),
  );
  // The rows themselves, so the sliced path has one dependency for "data
  // changed" and one for "window moved" instead of two for the same tick.
  const windowRows = createMemo(() => (isVirtual() ? deps.sortedData() : null));

  createEffect(
    on(
      windowResetKey,
      () => {
        setVisibleCount(windowBase());
        // A reshaped row set restarts at the top, matching the append window
        // collapsing back to its first page (the scroll container is scrolled
        // to 0 by the table, which owns the element).
        setViewportScrollTop(0);
      },
      { defer: true },
    ),
  );

  // Exact `seen` set the full walk would hold just before `start`, replayed
  // incrementally: a scroll step only pays for the rows it crossed, and a data
  // change rebuilds it once. Kept read-only during materialization so the
  // window's own keys never leak into the prefix.
  let prefixRows: T[] | null = null;
  let prefixUpTo = 0;
  let prefixSeen = new Set<string>();
  const seenBefore = (rows: T[], start: number): ReadonlySet<string> => {
    if (prefixRows !== rows || start < prefixUpTo) {
      prefixRows = rows;
      prefixUpTo = 0;
      prefixSeen = new Set<string>();
    }
    for (let i = prefixUpTo; i < start; i++) {
      const base = rowKey(rows[i], i);
      prefixSeen.add(prefixSeen.has(base) ? `${base}#${i}` : base);
    }
    prefixUpTo = start;
    return prefixSeen;
  };

  // Sliced materialization: only the mounted range creates/updates slots. The
  // key scheme is byte-identical to the full walk (same prefix, same `#index`
  // disambiguation), so mounted keys and rows do not change.
  const virtualItems = createMemo(() => {
    const rows = windowRows();
    if (!rows) return [];
    const win = virtualWindow();
    const start = Math.min(Math.max(win.startIndex, 0), rows.length);
    const end = Math.min(Math.max(win.endIndex, start), rows.length);
    const prefix = seenBefore(rows, start);
    const local = new Set<string>();
    const seen: KeySeen = {
      has: (key) => prefix.has(key) || local.has(key),
      add: (key) => {
        local.add(key);
      },
    };
    const items: BodySlot<T>[] = [];
    for (let i = start; i < end; i++) items.push(ensureRowSlot(rows[i], i, seen));
    // The registry is bounded by the row count; only drop entries under real
    // pressure (a long-lived table with churning keys), never every tick.
    if (rowSlots.size > rows.length * 2 + 64) {
      const live = new Set(items.map((item) => item.key));
      for (const key of rowSlots.keys()) if (!live.has(key)) rowSlots.delete(key);
    }
    return items;
  });

  const visibleItems = createMemo(() => {
    if (isVirtual()) return virtualItems();
    const items = bodyItems();
    return items.slice(0, Math.min(visibleCount(), items.length));
  });

  // One callback per window change, never per row — a single effect that
  // compares the mounted row identities. The snapshot's row objects are stable
  // references, so a re-sort or filter fires exactly once while a cell update
  // on an unchanged window fires nothing. Edges-only comparison would miss a
  // window whose middle rows changed and silently starve a symbol-keyed
  // consumer; the full sequence is ~80 reference compares, not 80 effects.
  let lastVisible: T[] = [];
  createEffect(() => {
    if (!props.onVisibleRowsChange) return;
    const rows: T[] = [];
    for (const item of visibleItems()) {
      if (item.kind === "row") rows.push(item.frame().row);
    }
    const same =
      rows.length === lastVisible.length && rows.every((row, i) => row === lastVisible[i]);
    if (same) return;
    lastVisible = rows;
    props.onVisibleRowsChange(rows);
  });

  const loadMore = () => {
    // Virtualized tables reach every row by scrolling; there is no page to grow.
    if (isVirtual()) return;
    const total = bodyItems().length;
    const step = Number.isFinite(windowBase()) ? windowBase() : total;
    setVisibleCount((n) => Math.min(n + step, total));
  };

  const hiddenCount = createMemo(() => {
    // A virtualized body reaches every row by scrolling; there is no hidden
    // page to advertise, and computing it would rebuild the full slot list.
    if (isVirtual()) return 0;
    const total = bodyItems().length;
    const shown = visibleItems().length;
    return total > shown ? total - shown : 0;
  });

  return {
    bodyItems,
    visibleItems,
    hiddenCount,
    loadMore,
    isGroupExpanded,
    isRowExpanded,
    toggleGroup,
    toggleRow,
    rowKey,
    isVirtual,
    startIndex: () => (isVirtual() ? virtualWindow().startIndex : 0),
    topSpacerHeight: () => (isVirtual() ? virtualWindow().topSpacerHeight : 0),
    bottomSpacerHeight: () => (isVirtual() ? virtualWindow().bottomSpacerHeight : 0),
    setViewport,
    windowResetKey,
  };
}
