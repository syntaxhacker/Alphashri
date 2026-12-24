// @vitest-environment happy-dom
import { Show, createSignal } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { usePatternListSorting } from "./usePatternListSorting";

/**
 * The lifted List sort contract: seeded from the rail sort, a header click
 * overrides it table-locally, and only a rail-sort change or leaving List
 * view reseeds. Timeframe/data changes never reach this hook, which is the
 * point — the state lives above the remount they can cause. Header clicks
 * toggle desc↔asc only (never clear — see the toggle-only tests below).
 */

function harness(initialSort: string | undefined, initialView: string) {
  const [sort, setSort] = createSignal<string | undefined>(initialSort);
  const [view, setView] = createSignal(initialView);
  let api: ReturnType<typeof usePatternListSorting> | undefined;
  render(() => {
    api = usePatternListSorting(sort, view);
    return <div data-testid="sorting-probe">{JSON.stringify(api.sorting())}</div>;
  });
  return {
    setSort,
    setView,
    commit: (next: { id: string; desc: boolean }[]) => api!.onSortingChange(next),
    sorting: () => JSON.parse(screen.getByTestId("sorting-probe").textContent ?? "null"),
  };
}

describe("usePatternListSorting", () => {
  afterEach(() => cleanup());

  test("seeds from the rail sort (confidence desc default, newest asc, distance none)", () => {
    expect(harness(undefined, "list").sorting()).toEqual([{ id: "confidence", desc: true }]);
    cleanup();
    expect(harness("newest", "list").sorting()).toEqual([{ id: "bars_ago", desc: false }]);
    cleanup();
    expect(harness("distance", "list").sorting()).toEqual([]);
  });

  test("a header-sort commit overrides the seed and survives unrelated re-renders", () => {
    const h = harness("confidence", "list");
    h.commit([{ id: "confidence", desc: false }]);
    expect(h.sorting()).toEqual([{ id: "confidence", desc: false }]);
    // A view signal write that stays on List (e.g. a data refresh touching
    // the memo graph) must not reseed.
    h.setView("list");
    expect(h.sorting()).toEqual([{ id: "confidence", desc: false }]);
  });

  test("a rail sort change reseeds, overriding the header sort", () => {
    const h = harness("confidence", "list");
    h.commit([{ id: "confidence", desc: false }]);
    h.setSort("newest");
    expect(h.sorting()).toEqual([{ id: "bars_ago", desc: false }]);
  });

  test("leaving List resets to the rail seed; returning does not resurrect the header sort", () => {
    const h = harness("confidence", "list");
    h.commit([{ id: "confidence", desc: false }]);
    h.setView("grid");
    expect(h.sorting()).toEqual([{ id: "confidence", desc: true }]);
    h.setView("list");
    expect(h.sorting()).toEqual([{ id: "confidence", desc: true }]);
  });

  test("leaving List for Matrix also resets (table-local contract)", () => {
    const h = harness("breakout", "list");
    h.commit([{ id: "symbol", desc: false }]);
    h.setView("matrix");
    expect(h.sorting()).toEqual([{ id: "breakout_score", desc: true }]);
  });

  test("toggle-only: a removal commit flips a seeded desc instead of clearing", () => {
    const h = harness("confidence", "list");
    // Seeded desc → header click asc (the table commits the flip)…
    h.commit([{ id: "confidence", desc: false }]);
    expect(h.sorting()).toEqual([{ id: "confidence", desc: false }]);
    // …→ next click would clear (sorting=[]); the hook flips back to desc.
    h.commit([]);
    expect(h.sorting()).toEqual([{ id: "confidence", desc: true }]);
    // And again: asc → (clear attempt) → desc, forever toggle-only.
    h.commit([{ id: "confidence", desc: false }]);
    h.commit([]);
    expect(h.sorting()).toEqual([{ id: "confidence", desc: true }]);
  });

  test("toggle-only: a removal commit flips a seeded asc (newest/Age) to desc", () => {
    const h = harness("newest", "list");
    expect(h.sorting()).toEqual([{ id: "bars_ago", desc: false }]);
    h.commit([]);
    expect(h.sorting()).toEqual([{ id: "bars_ago", desc: true }]);
    h.commit([]);
    expect(h.sorting()).toEqual([{ id: "bars_ago", desc: false }]);
  });

  test("toggle-only: unseeded distance stays empty on a removal commit, then toggles", () => {
    const h = harness("distance", "list");
    expect(h.sorting()).toEqual([]);
    // No previous direction to restore — an empty commit is a no-op.
    h.commit([]);
    expect(h.sorting()).toEqual([]);
    // First header click (table chooses its first-click direction)…
    h.commit([{ id: "bars_ago", desc: true }]);
    // …then toggles only, never back to empty.
    h.commit([]);
    expect(h.sorting()).toEqual([{ id: "bars_ago", desc: false }]);
    h.commit([]);
    expect(h.sorting()).toEqual([{ id: "bars_ago", desc: true }]);
  });

  test("reseedSorting bypasses the toggle guard (distance can clear to [])", () => {
    const [sort] = createSignal<string | undefined>("confidence");
    const [view] = createSignal("list");
    let api: ReturnType<typeof usePatternListSorting> | undefined;
    render(() => {
      api = usePatternListSorting(sort, view);
      return <div data-testid="reseed-probe">{JSON.stringify(api.sorting())}</div>;
    });
    const read = () => JSON.parse(screen.getByTestId("reseed-probe").textContent ?? "null");
    api!.onSortingChange([{ id: "bars_ago", desc: true }]);
    expect(read()).toEqual([{ id: "bars_ago", desc: true }]);
    // Via onSortingChange [] would flip (toggle-only); the modal-apply
    // reseed path must be able to clear to the distance seed.
    api!.reseedSorting("distance");
    expect(read()).toEqual([]);
    api!.reseedSorting("confidence");
    expect(read()).toEqual([{ id: "confidence", desc: true }]);
  });

  test("adoptSorting sets the exact URL sort and syncs the rail guard", () => {
    const [sort, setSort] = createSignal<string | undefined>("confidence");
    const [view] = createSignal("list");
    let api: ReturnType<typeof usePatternListSorting> | undefined;
    render(() => {
      api = usePatternListSorting(sort, view);
      return <div data-testid="adopt-probe">{JSON.stringify(api.sorting())}</div>;
    });
    const read = () => JSON.parse(screen.getByTestId("adopt-probe").textContent ?? "null");
    // A popped URL carrying both sort=newest and tsort=bars_ago:desc adopts
    // the explicit header sort; the rail guard is synced so it does not reseed.
    setSort("newest");
    api!.adoptSorting([{ id: "bars_ago", desc: true }], "newest");
    expect(read()).toEqual([{ id: "bars_ago", desc: true }]);
    setSort("newest");
    expect(read()).toEqual([{ id: "bars_ago", desc: true }]);
    // A later rail-sort change still reseeds as usual.
    setSort("range_pos");
    expect(read()).toEqual([{ id: "range_pos", desc: true }]);
  });

  test("All enter/exit keeps the header sort (view stays list; surface remounts)", () => {
    // Mirrors usePatternsPage wiring: All-timeframes is a separate flag that
    // swaps the rendered surface in place; the hook only ever sees `view`,
    // which stays "list" across All enter/exit, and the hook state lives
    // above the remounted surface probe.
    const [sort] = createSignal<string | undefined>("confidence");
    const [view, setView] = createSignal("list");
    const [allActive, setAllActive] = createSignal(false);
    let api: ReturnType<typeof usePatternListSorting> | undefined;
    render(() => {
      api = usePatternListSorting(sort, view);
      return (
        <div>
          <Show when={!allActive()} fallback={<div data-testid="all-surface">all</div>}>
            <div data-testid="list-surface">{JSON.stringify(api.sorting())}</div>
          </Show>
        </div>
      );
    });
    // Age sort via header: desc primary over the seeded secondary.
    api!.onSortingChange([
      { id: "bars_ago", desc: true },
      { id: "confidence", desc: true },
    ]);
    const expectAge = () =>
      expect(JSON.parse(screen.getByTestId("list-surface").textContent ?? "null")).toEqual([
        { id: "bars_ago", desc: true },
        { id: "confidence", desc: true },
      ]);
    expectAge();

    // Enter All: list surface unmounts, view signal untouched.
    setAllActive(true);
    expect(screen.getByTestId("all-surface")).toBeTruthy();
    expect(api!.sorting()).toEqual([
      { id: "bars_ago", desc: true },
      { id: "confidence", desc: true },
    ]);

    // Concrete-pick exit: All off, list surface remounts, Age order preserved.
    setAllActive(false);
    setView("list");
    expectAge();

    // A second All round-trip (live re-verified x2) also preserves it.
    setAllActive(true);
    setAllActive(false);
    expectAge();
  });
});
