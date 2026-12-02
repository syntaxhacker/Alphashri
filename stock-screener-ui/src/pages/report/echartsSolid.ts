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
    }
    if (pending !== null) {
      chart.setOption(pending, true);
      pending = null;
    }
  };

  const handleResize = () => {
    ensure();
    chart?.resize();
  };
  window.addEventListener("resize", handleResize);

  onCleanup(() => {
    cancelled = true;
    window.removeEventListener("resize", handleResize);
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
    chart?.resize();
  };

  return {
    ref: (node: HTMLDivElement) => {
      el = node;
      if (typeof ResizeObserver !== "undefined" && el && !ro) {
        ro = new ResizeObserver(() => {
          handleResize();
        });
        ro.observe(el);
      }
      ensure();
    },
    setChartOption,
  };
}
