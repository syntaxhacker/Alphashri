/**
 * Solid replacement for src/hooks/useECharts.ts (still React).
 * `echarts.init` on mount, `setChartOption` for updates, dispose on unmount.
 * The dynamic `loadEcharts()` import keeps echarts out of the entry chunk.
 */
import { onCleanup } from "solid-js";
import { loadEcharts } from "../../utils/loadEcharts";

type EChartsHandle = {
  setOption: (o: unknown, notMerge?: boolean) => void;
  resize: () => void;
  dispose: () => void;
  on: (event: string, cb: (params: unknown) => void) => void;
};

export function createECharts(options: { onChartClick?: (params: unknown) => void } = {}) {
  let el: HTMLDivElement | undefined;
  let chart: EChartsHandle | null = null;
  let lib: any = null;
  let pending: unknown = null;
  let cancelled = false;
  let ro: ResizeObserver | null = null;
  let rafId = 0;
  let lastW = 0;
  let lastH = 0;

  /**
   * ECharts prints "Can't get DOM width or height" and leaves an unusable
   * canvas when `init` runs on a hidden tab panel (`display:none` → 0×0). Init
   * is deferred until the node has a real box; the ResizeObserver retries when
   * the tab becomes visible, then applies the option that arrived while hidden.
   */
  const ensure = () => {
    if (!el || cancelled || !lib) return;
    if (!chart) {
      if (el.clientWidth <= 0 || el.clientHeight <= 0) return;
      chart = lib.init(el, null) as EChartsHandle;
      if (options.onChartClick) chart.on("click", options.onChartClick);
      // init() sizes the canvas to the current box; record it so the first
      // observer callback doesn't trigger a redundant resize.
      lastW = el.clientWidth;
      lastH = el.clientHeight;
    }
    if (pending !== null) {
      chart.setOption(pending, true);
      pending = null;
    }
  };

  const flushResize = () => {
    rafId = 0;
    if (!el || cancelled) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w <= 0 || h <= 0) {
      // Reset so a re-show at the previous size is treated as a real change.
      lastW = 0;
      lastH = 0;
      return;
    }
    const sizeChanged = w !== lastW || h !== lastH;
    const hadChart = chart != null;
    ensure();
    if (chart && hadChart && sizeChanged) {
      chart.resize();
    }
    if (chart) {
      lastW = w;
      lastH = h;
    }
  };

  const scheduleResize = () => {
    if (cancelled || rafId) return;
    rafId = requestAnimationFrame(flushResize);
  };

  onCleanup(() => {
    cancelled = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    ro?.disconnect();
    ro = null;
    chart?.dispose();
    chart = null;
  });

  const setChartOption = async (option: unknown) => {
    pending = option;
    if (!el || cancelled) return;
    lib = lib ?? (await loadEcharts());
    if (!el || cancelled || !lib) return;
    ensure();
  };

  return {
    ref: (node: HTMLDivElement) => {
      el = node;
      if (typeof ResizeObserver !== "undefined" && !ro) {
        ro = new ResizeObserver(() => {
          scheduleResize();
        });
        ro.observe(el);
      }
      ensure();
    },
    setChartOption,
  };
}
