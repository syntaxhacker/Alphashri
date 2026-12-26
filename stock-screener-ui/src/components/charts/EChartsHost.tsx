import { createEffect, onCleanup, onMount, type JSX } from "solid-js";
import type * as ECharts from "echarts";
import { loadEcharts } from "../../utils/loadEcharts";

const hasArea = (size?: { width: number; height: number }): size is { width: number; height: number } =>
  !!size && size.width > 0 && size.height > 0;

// Poll cadence for hosts mounted detached (Storybook/test harnesses append
// the subtree after the mount effect already ran).
const CONNECT_RETRY_DELAY_MS = 50;

// One window listener serves every mounted host. A report desk can hold a
// dozen charts; binding a resize handler per host multiplied both the listener
// count and the work each window resize event dispatched.
const windowResizeListeners = new Set<() => void>();
let windowResizeBound = false;
const dispatchWindowResize = () => {
  for (const listener of windowResizeListeners) listener();
};
function subscribeWindowResize(listener: () => void): () => void {
  windowResizeListeners.add(listener);
  if (!windowResizeBound) {
    window.addEventListener("resize", dispatchWindowResize);
    windowResizeBound = true;
  }
  return () => {
    windowResizeListeners.delete(listener);
    if (windowResizeListeners.size === 0 && windowResizeBound) {
      window.removeEventListener("resize", dispatchWindowResize);
      windowResizeBound = false;
    }
  };
}

type OptionRecord = Record<string, unknown>;

const isOptionRecord = (value: unknown): value is OptionRecord => {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const isSeriesData = (value: unknown): boolean =>
  Array.isArray(value) || ArrayBuffer.isView(value);

type OptionUpdate = { kind: "skip" } | { kind: "merge"; option: OptionRecord };

/**
 * Classifies an option rebuild against the option ECharts last received.
 * `skip` means every reference is unchanged (nothing to paint); `merge` is a
 * series-data-only patch for a price tick; `null` means the structure changed
 * and the caller must do a full replace. Comparison is by reference on purpose:
 * a rebuild that shares static leaves is a tick, anything else is ambiguous and
 * takes the safe full-replace path. ECharts deep-clones every raw option, so a
 * one-series patch also skips the clone of the whole chart model.
 */
function classifyOptionUpdate(previous: unknown, next: unknown): OptionUpdate | null {
  if (previous === next) return { kind: "skip" };
  if (!isOptionRecord(previous) || !isOptionRecord(next)) return null;
  const previousKeys = Object.keys(previous);
  const nextKeys = Object.keys(next);
  if (previousKeys.length !== nextKeys.length) return null;
  for (const key of nextKeys) {
    if (!Object.prototype.hasOwnProperty.call(previous, key)) return null;
    if (key !== "series" && previous[key] !== next[key]) return null;
  }
  const previousSeries = previous.series;
  const nextSeries = next.series;
  if (!Array.isArray(previousSeries) || !Array.isArray(nextSeries)) return null;
  if (previousSeries.length === 0 || previousSeries.length !== nextSeries.length) return null;
  let dataChanged = false;
  const patch: OptionRecord[] = [];
  for (let index = 0; index < nextSeries.length; index += 1) {
    const before = previousSeries[index];
    const after = nextSeries[index];
    if (!isOptionRecord(before) || !isOptionRecord(after)) return null;
    const beforeKeys = Object.keys(before);
    const afterKeys = Object.keys(after);
    if (beforeKeys.length !== afterKeys.length) return null;
    for (const key of afterKeys) {
      if (!Object.prototype.hasOwnProperty.call(before, key)) return null;
      if (key !== "data" && before[key] !== after[key]) return null;
    }
    if (before.data !== after.data) {
      // A dropped/unsupported data payload is a structural change, not a tick.
      if (!isSeriesData(after.data)) return null;
      dataChanged = true;
    }
    patch.push({ data: after.data });
  }
  return dataChanged ? { kind: "merge", option: { series: patch } } : { kind: "skip" };
}

/** Only the lifecycle methods the host owns are exposed to consumers. */
export type EChartsHostInstance = Pick<
  ECharts.ECharts,
  "setOption" | "resize" | "dispose" | "on" | "off"
>;

export interface EChartsHostProps {
  /** Solid accessor: the host tracks it and re-applies when the value changes.
   *  A null/undefined value defers loading until the first real option. */
  option: () => unknown;
  /** Called once with the live instance, after the first option and resize. */
  onReady?: (instance: EChartsHostInstance) => void;
  onClick?: (params: any) => void;
  class?: string;
  style?: JSX.CSSProperties;
  "data-testid"?: string;
  /** Accessible name for the chart; falls back to the test id when omitted. */
  label?: string;
  /** Id of an element that describes the chart, when one exists. */
  describedBy?: string;
  /** Forwarded as `setOption`'s notMerge argument. Omit it to let the host
   *  merge series-data-only updates (a price tick) and replace on any
   *  structural change; pass true/false to force one mode. */
  notMerge?: boolean;
  /**
   * Content key for the option. When supplied, a new option identity with the
   * same key is not pushed to ECharts: callers rebuild the option from fresh
   * arrays on every poll, and a full `setOption` for unchanged content drops
   * and re-creates the chart's internal model for nothing. Omit it to keep
   * identity-only behaviour.
   */
  optionKey?: string;
  /** Init renderer. Kept configurable so migrated charts keep their renderer. */
  renderer?: "canvas" | "svg";
}

/**
 * One owner for the ECharts lifecycle: lazy load, init, setOption, resize and
 * dispose. Consumers only build options; they never touch the instance.
 */
export function EChartsHost(props: EChartsHostProps) {
  let hostEl: HTMLDivElement | undefined;
  let chart: EChartsHostInstance | undefined;
  let loadStarted = false;
  let disposed = false;
  let hasOption = false;
  let pendingOption: unknown;
  let pendingOptionKey: string | undefined;
  let lastAppliedOptionKey: string | undefined;
  let lastAppliedOption: unknown;
  let lastSize: { width: number; height: number } | undefined;
  /** Last size actually pushed to this instance's canvas, to dedupe entries. */
  let lastAppliedSize: { width: number; height: number } | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let boundClick: ((params: any) => void) | undefined;
  let clickHandler: ((params: any) => void) | undefined;
  let readyNotified = false;
  let resizeFrame = 0;
  let resizeUseCachedSize = true;
  let connectRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribeResize: (() => void) | undefined;

  // An observation can arrive while the host is mounted but its node has been
  // detached (e.g. a window desk removed the panel). ECharts throws when a
  // dead container is resized or re-optioned, so guard every instance call.
  const isAlive = () => !disposed && !!hostEl && hostEl.isConnected !== false;

  const applyOption = (option: unknown, optionKey?: string) => {
    if (!chart || !isAlive() || option == null) return;
    // Same content, new object identity: keep the painted model.
    if (optionKey !== undefined && optionKey === lastAppliedOptionKey) return;
    lastAppliedOptionKey = optionKey;
    const previous = lastAppliedOption;
    lastAppliedOption = option;
    const notMerge = props.notMerge;
    if (notMerge !== undefined) {
      chart.setOption(option as never, notMerge);
      return;
    }
    const update = classifyOptionUpdate(previous, option);
    if (update?.kind === "skip") return;
    if (update?.kind === "merge") {
      chart.setOption(update.option as never, { notMerge: false, lazyUpdate: true });
      return;
    }
    chart.setOption(option as never, true);
  };

  const resizeChart = (useCachedSize = true) => {
    if (!chart || !isAlive()) return;
    try {
      if (useCachedSize && hasArea(lastSize)) {
        // The observer re-delivers the same box after unrelated layout passes;
        // resizing an already-sized canvas is a full ECharts/zrender re-layout.
        if (
          lastAppliedSize &&
          lastAppliedSize.width === lastSize.width &&
          lastAppliedSize.height === lastSize.height
        ) {
          return;
        }
        chart.resize({ width: lastSize.width, height: lastSize.height });
        lastAppliedSize = { width: lastSize.width, height: lastSize.height };
        return;
      }
      // A live-measured resize owns the geometry ECharts just read; the next
      // observer entry must be allowed to apply its own measurement.
      lastAppliedSize = undefined;
      chart.resize();
    } catch (error) {
      // A transient resize failure must not become an unhandled rAF error or
      // poison lastAppliedSize; the next observer entry can retry the same box.
      console.warn(`[EChartsHost] resize failed for ${props.label ?? props["data-testid"] ?? "chart"}`, error);
    }
  };

  // Defer to a frame, coalescing bursts: a synchronous resize right after the
  // first setOption can truncate labels (see EChart), and onReady waits for
  // this first frame to land so it still follows the first resize.
  const scheduleResize = (useCachedSize = true) => {
    resizeUseCachedSize = useCachedSize;
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      const useCached = resizeUseCachedSize;
      resizeUseCachedSize = true;
      resizeChart(useCached);
      if (!readyNotified && chart && isAlive()) {
        readyNotified = true;
        props.onReady?.(chart);
      }
    });
  };

  // A window resize can precede the observer's next callback; let ECharts
  // measure the live DOM instead of repainting at the last observed size.
  const onWindowResize = () => scheduleResize(false);

  const stopConnectRetry = () => {
    if (connectRetryTimer !== undefined) {
      clearTimeout(connectRetryTimer);
      connectRetryTimer = undefined;
    }
  };

  // A detached mount (e.g. Storybook's solidStory renders into a detached
  // div, appended later) fires the option effect while !isConnected, and
  // that effect never re-runs on append — poll until connected or disposed
  // instead of dropping the load. App-mounted hosts never enter this path.
  const scheduleConnectRetry = () => {
    if (disposed || chart || loadStarted || connectRetryTimer !== undefined) return;
    connectRetryTimer = setTimeout(() => {
      connectRetryTimer = undefined;
      ensureChart();
    }, CONNECT_RETRY_DELAY_MS);
  };

  const ensureChart = () => {
    if (loadStarted || chart || !hasOption || disposed) return;
    if (!isAlive()) {
      scheduleConnectRetry();
      return;
    }
    stopConnectRetry();
    loadStarted = true;
    void loadEcharts()
      .then((lib: any) => {
        // The load is async: the host may have been unmounted, or its element
        // detached, before the lazy chunk resolved. Re-arm so the retry poll
        // can re-enter once connected (loadEcharts caches its promise, so
        // the chunk still loads only once).
        if (!lib || disposed || chart) {
          loadStarted = false;
          return;
        }
        if (!isAlive()) {
          loadStarted = false;
          scheduleConnectRetry();
          return;
        }
        chart = lib.init(hostEl, undefined, {
          renderer: props.renderer ?? "canvas",
        }) as EChartsHostInstance;
        if (clickHandler) {
          chart.on("click", clickHandler);
          boundClick = clickHandler;
        }
        applyOption(pendingOption, pendingOptionKey);
        scheduleResize();
      })
      .catch(() => {
        loadStarted = false;
      });
  };

  createEffect(() => {
    const next = props.option();
    const nextKey = props.optionKey;
    if (next == null) return;
    pendingOption = next;
    pendingOptionKey = nextKey;
    hasOption = true;
    if (chart) applyOption(next, nextKey);
    else ensureChart();
  });

  // Rebind by handler identity: a new closure must not leave the old one
  // firing, and removing the handler must detach it.
  createEffect(() => {
    const next = props.onClick;
    const previous = clickHandler;
    clickHandler = next;
    if (!chart || previous === next) return;
    if (previous && boundClick === previous) {
      chart.off("click", previous);
      boundClick = undefined;
    }
    if (next) {
      chart.on("click", next);
      boundClick = next;
    }
  });

  onMount(() => {
    const el = hostEl;
    if (!el) return;

    unsubscribeResize = subscribeWindowResize(onWindowResize);
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[entries.length - 1]?.contentRect;
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        lastSize = { width: rect.width, height: rect.height };
        if (chart) scheduleResize();
        else ensureChart();
      });
      resizeObserver.observe(el);
    }
  });

  onCleanup(() => {
    disposed = true;
    stopConnectRetry();
    unsubscribeResize?.();
    unsubscribeResize = undefined;
    resizeObserver?.disconnect();
    resizeObserver = undefined;
    if (resizeFrame) {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = 0;
    }
    resizeUseCachedSize = true;
    lastSize = undefined;
    lastAppliedSize = undefined;
    lastAppliedOptionKey = undefined;
    lastAppliedOption = undefined;
    boundClick = undefined;
    clickHandler = undefined;
    try {
      chart?.dispose();
    } catch {
      // A detached canvas can throw on dispose; teardown must still finish.
    }
    chart = undefined;
  });

  return (
    <div
      ref={(el) => (hostEl = el)}
      class={props.class}
      style={props.style}
      data-testid={props["data-testid"]}
      role="img"
      aria-label={props.label ?? props["data-testid"]}
      aria-describedby={props.describedBy}
      tabIndex={0}
    />
  );
}
