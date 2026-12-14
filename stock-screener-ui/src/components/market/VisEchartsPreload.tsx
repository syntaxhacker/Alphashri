import { onCleanup, onMount } from "solid-js";
import { loadEcharts } from "@/utils/loadEcharts";

// Idle ECharts preload for the Market Vis host (SymbolDockProvider's
// patternsFullscreen warm-up precedent): the chunk is fetched during idle
// time after the Vis panel opens — overlapping the snapshot wait on a deep
// link — instead of starting only when the first canvas mounts. Scheduled
// once per session by the module flag below; an unmount before the idle tick
// cancels and re-arms so a remount can schedule again. A failed preload is
// swallowed here: loadEcharts drops its cached promise on rejection, so the
// first real canvas call retries and surfaces any error itself.
let preloadScheduled = false;

export function VisEchartsPreload() {
  onMount(() => {
    if (typeof window === "undefined" || preloadScheduled) return;
    preloadScheduled = true;
    let fired = false;
    const run = () => {
      fired = true;
      void loadEcharts().catch(() => undefined);
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(run, { timeout: 1500 });
      onCleanup(() => {
        w.cancelIdleCallback?.(id);
        if (!fired) preloadScheduled = false;
      });
      return;
    }
    const id = window.setTimeout(run, 800);
    onCleanup(() => {
      window.clearTimeout(id);
      if (!fired) preloadScheduled = false;
    });
  });
  return null;
}

/** Test seam: re-arms the once-per-session schedule between cases. */
export function __resetVisEchartsPreloadForTests() {
  preloadScheduled = false;
}
