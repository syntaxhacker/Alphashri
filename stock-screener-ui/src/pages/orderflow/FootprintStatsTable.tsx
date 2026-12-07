import { For, Show, createSignal, onMount, onCleanup } from "solid-js";
import type { FootprintColumn } from "./footprintModel";
import { formatPrice, formatQty, formatSignedQty } from "./footprintModel";
import { ORDERFLOW_INKS } from "./orderflowPalette";

/** Pure predicate: does the content overflow the scroll region? */
export function needsScroll(scrollWidth: number, clientWidth: number): boolean {
  return scrollWidth > clientWidth + 1;
}

/**
 * Per-bar Volume / Delta / POC, horizontally scrollable. This is the
 * table under a Tradoor-style footprint; it lives in the DOM because the
 * canvas already owns the cells and a second aligned canvas would duplicate
 * the text raster.
 */
export function FootprintStatsTable(props: { columns: FootprintColumn[] }) {
  const total = () => props.columns.length;
  const cols = () => props.columns.slice(-30);
  const shown = () => cols().length;
  const [canScroll, setCanScroll] = createSignal(false);
  let scrollEl: HTMLDivElement | undefined;
  onMount(() => {
    if (!scrollEl) return;
    const check = () => setCanScroll(needsScroll(scrollEl!.scrollWidth, scrollEl!.clientWidth));
    check();
    const observer = new ResizeObserver(check);
    observer.observe(scrollEl);
    if (scrollEl.firstElementChild) observer.observe(scrollEl.firstElementChild);
    onCleanup(() => observer.disconnect());
  });
  return (
    <div
      class="flex h-[104px] shrink-0 flex-col overflow-hidden border-t border-fin-border bg-fin-surface"
      data-testid="orderflow-stats-table"
    >
      <div class="flex shrink-0 items-center justify-between border-b border-fin-border px-2 py-0.5">
        <span class="text-ui-micro font-semibold tracking-[0.06em] text-fin-text-muted">
          BAR STATS
        </span>
        <span class="text-ui-micro text-fin-text-muted">
          {shown()} of {total()} bars{canScroll() ? " · scroll →" : ""}
        </span>
      </div>
      <Show
        when={cols().length > 0}
        fallback={<div data-testid="orderflow-stats-empty" class="p-2 text-ui-micro text-fin-text-muted">No bars in view.</div>}
      >
        <div
          data-testid="orderflow-stats-scroll"
          ref={(el) => (scrollEl = el)}
          class="min-h-0 flex-1 overflow-x-auto overflow-y-hidden focus-visible:ring-1 focus-visible:ring-fin-primary focus-visible:outline-none"
          aria-label="Bar statistics, horizontally scrollable"
          role="region"
          tabIndex={0}
        >
          <table class="border-collapse font-mono text-ui-micro tabular-nums">
            <thead>
              <tr>
                <th class="sticky left-0 z-10 bg-fin-surface px-2 py-0.5 text-left font-medium text-fin-text-muted">
                  BAR
                </th>
                <For each={cols()}>
                  {(column) => (
                    <th class="min-w-[54px] px-1 py-0.5 text-right font-medium text-fin-text-muted">
                      {column.label}
                    </th>
                  )}
                </For>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th class="sticky left-0 z-10 bg-fin-surface px-2 py-0.5 text-left font-medium text-fin-text-muted">
                  VOL
                </th>
                <For each={cols()}>
                  {(column) => (
                    <td class="px-1 py-0.5 text-right text-fin-text">
                      {formatQty(column.volume)}
                    </td>
                  )}
                </For>
              </tr>
              <tr>
                <th class="sticky left-0 z-10 bg-fin-surface px-2 py-0.5 text-left font-medium text-fin-text-muted">
                  Δ
                </th>
                <For each={cols()}>
                  {(column) => (
                    <td
                      class="px-1 py-0.5 text-right"
                      style={{
                        color:
                          column.delta >= 0 ? ORDERFLOW_INKS.buy : ORDERFLOW_INKS.sell,
                      }}
                    >
                      {formatSignedQty(column.delta)}
                    </td>
                  )}
                </For>
              </tr>
              <tr>
                <th class="sticky left-0 z-10 bg-fin-surface px-2 py-0.5 text-left font-medium text-fin-text-muted">
                  POC
                </th>
                <For each={cols()}>
                  {(column) => (
                    <td class="px-1 py-0.5 text-right text-fin-text-muted">
                      {formatPrice(column.poc)}
                    </td>
                  )}
                </For>
              </tr>
            </tbody>
          </table>
        </div>
      </Show>
    </div>
  );
}
