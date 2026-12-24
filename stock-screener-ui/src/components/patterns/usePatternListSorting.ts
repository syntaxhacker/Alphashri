import { createEffect, createSignal, type Accessor } from "solid-js";
import { sortingFor } from "./patternListSort";
import type { SortEntry } from "@/components/common/TanStackTable";

/**
 * Owns the List view's header sort above `PatternListView`, so a header sort
 * survives the remounts a timeframe switch can cause (the results surface
 * swaps to its placeholder when the new timeframe has no rows, unmounting
 * the table). Header clicks stay table-local: they never write the rail
 * `filters.sort` (PatternsContainer mirrors the lifted sorting to `tsort=`).
 * Two events reseed from the rail sort: the rail sort
 * itself changes (Filters modal), and the view leaves List (List↔Grid/Matrix
 * reset, per the documented table-local contract). All-timeframes is not a
 * view change — it renders in place with `view()` still "list" — so entering
 * or leaving All never reseeds; the header sort survives the remount of the
 * list surface underneath it.
 *
 * Header clicks toggle direction only, never clear: the table's third-click
 * removal (`sorting=[]`) is intercepted and replaced with the opposite
 * direction of the previous sort, so a seeded column can never silently
 * drop to "no sort". An unseeded (distance) start has no previous direction
 * to restore, so its first click keeps the table's own first-click direction
 * (numeric descending, text ascending) and toggles from there.
 */
export function usePatternListSorting(sort: Accessor<string | undefined>, view: Accessor<string>) {
  const [sorting, setSorting] = createSignal<SortEntry[]>(sortingFor(sort()));

  let prevSort = sort();
  createEffect(() => {
    const next = sort();
    if (next === prevSort) return;
    prevSort = next;
    setSorting(sortingFor(next));
  });

  let prevView = view();
  createEffect(() => {
    const next = view();
    const wasList = prevView === "list";
    prevView = next;
    if (wasList && next !== "list") setSorting(sortingFor(sort()));
  });

  return {
    sorting,
    // Raw URL adoption: set an exact header sort and sync the rail-sort guard
    // so a same-commit `sort` change (a popped URL carrying both `sort=` and
    // `tsort=`) cannot reseed over the explicit header sort afterwards.
    adoptSorting: (next: SortEntry[], railSort: string | undefined = sort()) => {
      prevSort = railSort;
      setSorting(next);
    },
    // Programmatic reseed from a rail sort (Filters modal Apply). Bypasses
    // the toggle guard below via the internal setter, so reseeding to
    // `distance` can legitimately clear to [].
    reseedSorting: (railSort?: string) => setSorting(sortingFor(railSort)),
    onSortingChange: (next: SortEntry[]) => {
      // Toggle-only contract: a removal commit flips the previous primary
      // sorter instead of clearing it. `PatternListView` also disables the
      // table's removal path; this guard keeps the contract for any other
      // caller that commits an empty sort directly.
      if (next.length === 0) {
        const prev = sorting();
        if (prev.length > 0) {
          setSorting([{ id: prev[0].id, desc: !prev[0].desc }]);
          return;
        }
      }
      setSorting(next);
    },
  };
}
