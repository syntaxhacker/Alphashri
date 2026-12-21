import { animate, stagger } from "animejs";
import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import { NEGATIVE, POSITIVE, TEXT } from "@/ui/palette";

/**
 * Text-only flash for cells that update on a market snapshot tick.
 *
 * The animation is deliberately owned by a module-level registry, not by the
 * cell component: the screener replaces a row object on every tick, so a cell's
 * DOM node is recreated while the row (symbol) stays the same. The registry is
 * keyed by `symbol|columnId`, so the previous value survives that remount and a
 * new tick can still be compared with the one before it.
 *
 * One flush == one snapshot tick: every changed cell is queued synchronously and
 * drained in a microtask, grouped by column id. A group gets exactly one
 * `animate()` call with `stagger()`; individual cells only carry their target,
 * direction and final ink.
 */

export type ValueFlashDirection = "up" | "down" | "flat";

/**
 * Total tint lifetime. 340 ms (the old value) left the change visible for
 * barely a fifth of a second on a dense table; a tick arrives at most every
 * couple of seconds, so a longer flash never piles up.
 */
export const VALUE_FLASH_DURATION_MS = 1400;
/** Share of the duration the tint holds before it starts resolving to the ink. */
export const VALUE_FLASH_HOLD_RATIO = 0.6;
/** Slide/fade stays brisk; only the tint is stretched to a readable hold. */
export const VALUE_FLASH_MOTION_MS = 400;
export const VALUE_FLASH_STAGGER_MS = 4;
/** At most this many column groups animate at once; the rest land instantly. */
export const MAX_CONCURRENT_VALUE_FLASHES = 6;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** Same media query check the other market motion surfaces use. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

export interface ValueFlashOptions {
  /** Stable identity: row symbol + column id. Never a DOM index. */
  cellKey: string;
  /** Column group; all cells in one group share a single animate() call. */
  columnId: string;
  /** Reactive numeric value. Non-finite values only reset the baseline. */
  value: () => number | null | undefined;
  /** Ink the tint resolves to. Defaults to the element's computed colour. */
  ink?: () => string | undefined;
}

export interface ValueFlashHandle {
  /** Ref callback for the text node that should animate. */
  ref: (element: HTMLElement) => void;
  /** Current flash direction, for `data-flash-direction` and tests. */
  direction: Accessor<ValueFlashDirection>;
}

interface FlashHandle {
  cancel?: () => void;
}

interface FlashRun {
  id: number;
  done: boolean;
  handle: FlashHandle;
  cells: Map<CellRecord, HTMLElement>;
}

interface CellRecord {
  key: string;
  columnId: string;
  previous: number | undefined;
  element: HTMLElement | undefined;
  ink: string | undefined;
  run: FlashRun | undefined;
  detachToken: number;
  setDirection: (direction: ValueFlashDirection) => void;
  direction: Accessor<ValueFlashDirection>;
}

const registry = new Map<string, CellRecord>();
const pending = new Map<CellRecord, ValueFlashDirection>();
let flushScheduled = false;
let activeRuns = 0;
let runSequence = 0;

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function ensureRecord(key: string, columnId: string): CellRecord {
  const existing = registry.get(key);
  if (existing) {
    existing.columnId = columnId;
    return existing;
  }
  const [direction, setDirection] = createSignal<ValueFlashDirection>("flat");
  const record: CellRecord = {
    key,
    columnId,
    previous: undefined,
    element: undefined,
    ink: undefined,
    run: undefined,
    detachToken: 0,
    setDirection,
    direction,
  };
  registry.set(key, record);
  return record;
}

/** Restores the semantic ink/transform the cell class already provides. */
function clearFlashStyles(element: HTMLElement): void {
  element.style.transform = "";
  element.style.opacity = "";
  element.style.color = "";
}

function semanticInk(element: HTMLElement, fallback: string): string {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }
  // Style read only: `color` does not depend on box layout, so this never
  // forces a reflow. The animation itself writes transform/opacity/colour.
  const computed = window.getComputedStyle(element).color;
  return computed && computed !== "rgba(0, 0, 0, 0)" ? computed : fallback;
}

function finishRun(run: FlashRun): void {
  if (run.done) return;
  run.done = true;
  activeRuns = Math.max(0, activeRuns - 1);
  for (const [record, element] of run.cells) {
    if (record.run === run) {
      record.run = undefined;
      record.setDirection("flat");
    }
    clearFlashStyles(element);
  }
}

/** Cancels a group run and lands every cell it still owns on its final state. */
function cancelRun(run: FlashRun | undefined): void {
  if (!run || run.done) return;
  run.done = true;
  activeRuns = Math.max(0, activeRuns - 1);
  try {
    run.handle.cancel?.();
  } catch {
    // A cancelled animation is already in its final state; never let a
    // provider-specific cancel error escape into the render path.
  }
  for (const [record, element] of run.cells) {
    if (record.run === run) {
      record.run = undefined;
      record.setDirection("flat");
    }
    clearFlashStyles(element);
  }
}

function enqueue(record: CellRecord, direction: ValueFlashDirection): void {
  if (record.run) cancelRun(record.run);
  if (prefersReducedMotion()) {
    record.setDirection("flat");
    if (record.element) clearFlashStyles(record.element);
    return;
  }
  record.setDirection(direction);
  pending.set(record, direction);
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(flushPending);
  }
}

function startGroup(
  entries: Array<{ record: CellRecord; direction: ValueFlashDirection }>,
): void {
  const live = entries.filter(
    (entry): entry is { record: CellRecord & { element: HTMLElement }; direction: ValueFlashDirection } =>
      entry.record.element != null && entry.record.element.isConnected !== false,
  );
  if (live.length === 0) return;

  if (activeRuns >= MAX_CONCURRENT_VALUE_FLASHES) {
    for (const { record } of live) {
      record.setDirection("flat");
      if (record.element) clearFlashStyles(record.element);
    }
    return;
  }

  const elements = live.map((entry) => entry.record.element);
  const tints = live.map((entry) =>
    entry.direction === "up" ? POSITIVE : entry.direction === "down" ? NEGATIVE : TEXT,
  );
  const inks = live.map((entry, index) =>
    entry.record.ink ?? semanticInk(elements[index], tints[index]),
  );

  let run: FlashRun | undefined;
  const holdMs = Math.round(VALUE_FLASH_DURATION_MS * VALUE_FLASH_HOLD_RATIO);
  const fadeMs = VALUE_FLASH_DURATION_MS - holdMs;
  const handle = animate(elements, {
    translateY: { from: 3, to: 0, duration: VALUE_FLASH_MOTION_MS },
    opacity: { from: 0.55, to: 1, duration: VALUE_FLASH_MOTION_MS },
    // Hold the direction tint, then resolve to the semantic ink: a single
    // fade-out was over before the eye could attribute it to a row.
    color: (_target, index) => [
      { from: tints[index ?? 0], to: tints[index ?? 0], duration: holdMs },
      { to: inks[index ?? 0], duration: fadeMs },
    ],
    duration: VALUE_FLASH_DURATION_MS,
    ease: "out(3)",
    delay: stagger(VALUE_FLASH_STAGGER_MS),
    composition: "replace",
    onComplete: () => {
      if (run) finishRun(run);
    },
  });

  run = {
    id: ++runSequence,
    done: false,
    handle,
    cells: new Map(live.map((entry, index) => [entry.record, elements[index]])),
  };
  activeRuns += 1;
  for (const { record } of live) record.run = run;
}

function flushPending(): void {
  flushScheduled = false;
  if (pending.size === 0) return;
  const batch = new Map(pending);
  pending.clear();

  const groups = new Map<string, Array<{ record: CellRecord; direction: ValueFlashDirection }>>();
  for (const [record, direction] of batch) {
    const group = groups.get(record.columnId);
    if (group) group.push({ record, direction });
    else groups.set(record.columnId, [{ record, direction }]);
  }
  for (const entries of groups.values()) startGroup(entries);
}

/** Test-only: cancels in-flight runs and drops every remembered baseline. */
export function resetValueFlash(): void {
  const runs = new Set<FlashRun>();
  for (const record of registry.values()) {
    if (record.run) runs.add(record.run);
  }
  for (const run of runs) cancelRun(run);
  pending.clear();
  registry.clear();
  activeRuns = 0;
  runSequence = 0;
  flushScheduled = false;
}

/**
 * Registers one numeric text cell. The returned `ref` goes on the element that
 * holds the text; the returned `direction` is the current up/down/flat state.
 */
export function useValueFlash(options: ValueFlashOptions): ValueFlashHandle {
  const record = ensureRecord(options.cellKey, options.columnId);

  const ref = (element: HTMLElement) => {
    // A fresh element for the same stable key is a remount, not a new cell:
    // invalidate the deferred-detach check and keep the baseline.
    record.detachToken += 1;
    record.element = element;
    record.ink = untrack(() => options.ink?.());
  };

  createEffect(() => {
    const current = options.value();
    const previous = record.previous;
    record.previous = isFiniteNumber(current) ? current : undefined;
    if (previous === undefined || record.previous === undefined || previous === record.previous) {
      return;
    }
    enqueue(record, record.previous > previous ? "up" : "down");
  });

  onCleanup(() => {
    if (record.element == null) return;
    record.element = undefined;
    const token = ++record.detachToken;
    // A cell re-render disposes the old node and creates the new one in the
    // same commit. Defer the decision one microtask so a remount keeps the run;
    // a real unmount cancels it.
    queueMicrotask(() => {
      if (record.detachToken !== token || record.element != null) return;
      cancelRun(record.run);
      if (registry.get(record.key) === record) registry.delete(record.key);
    });
  });

  return { ref, direction: record.direction };
}
