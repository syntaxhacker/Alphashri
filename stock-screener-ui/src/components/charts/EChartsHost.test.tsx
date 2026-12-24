// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { render as solidRender } from "solid-js/web";

const mocks = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const on = vi.fn();
  const off = vi.fn();
  const instance = { setOption, resize, dispose, on, off };
  const init = vi.fn(() => instance);
  const load = vi.fn(async () => ({ init }));
  return { setOption, resize, dispose, on, off, instance, init, load };
});

vi.mock("../../utils/loadEcharts", () => ({ loadEcharts: mocks.load }));

import { EChartsHost } from "./EChartsHost";
import { EChartSolid } from "../paper-trading/EChartSolid";
import { buildPatternChartOption } from "../patterns/patternChartOption";
import { UTC_CANDLES, UTC_HIT } from "../patterns/patternTestFixtures";

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observe = vi.fn();
  readonly disconnect = vi.fn();
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  emit(width: number, height: number) {
    this.callback(
      [{ contentRect: { width, height } } as DOMRectReadOnly] as unknown as ResizeObserverEntry[],
      this as unknown as ResizeObserver,
    );
  }
}

let mockRafQueue = new Map<number, FrameRequestCallback>();
let mockRafId = 0;
const mockCancelRaf = vi.fn((id: number) => {
  mockRafQueue.delete(id);
});

function stubRaf() {
  mockRafQueue = new Map();
  mockRafId = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = ++mockRafId;
    mockRafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", mockCancelRaf);
}

function flushRaf() {
  const pending = [...mockRafQueue.values()];
  mockRafQueue.clear();
  for (const cb of pending) cb(0);
}

let resolveLoad: (() => void) | undefined;

function deferredLoad() {
  resolveLoad = undefined;
  mocks.load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveLoad = () => resolve({ init: mocks.init } as never);
      }),
  );
}

beforeEach(() => {
  for (const spy of [mocks.setOption, mocks.resize, mocks.dispose, mocks.on, mocks.off, mocks.init, mocks.load]) {
    spy.mockClear();
  }
  mocks.load.mockImplementation(async () => ({ init: mocks.init }));
  FakeResizeObserver.instances = [];
  mockCancelRaf.mockClear();
  stubRaf();
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("EChartsHost lifecycle", () => {
  it("loads once, inits once, applies the accessor option and notifies onReady", async () => {
    deferredLoad();
    const option = { series: [{ type: "line", data: [1] }] };
    const onReady = vi.fn();
    render(() => (
      <EChartsHost option={() => option} onReady={onReady} data-testid="host-chart" />
    ));
    const el = screen.getByTestId("host-chart");

    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));
    // A size seen before the async load lands is used for the first paint.
    FakeResizeObserver.instances[0]!.emit(320, 200);
    resolveLoad?.();

    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
    expect(mocks.init).toHaveBeenCalledTimes(1);
    expect(mocks.init.mock.calls[0][0]).toBe(el);
    expect(mocks.setOption).toHaveBeenCalledWith(option, true);
    // First resize is deferred to the next frame, and onReady follows it.
    expect(mocks.resize).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(1);
    expect(mocks.resize).toHaveBeenCalledWith({ width: 320, height: 200 });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledWith(mocks.instance);
    expect(mocks.resize.mock.invocationCallOrder[0]).toBeLessThan(onReady.mock.invocationCallOrder[0]);
  });

  it("re-applies changed options without re-initializing and honors notMerge=false", async () => {
    const [option, setOption] = createSignal({ v: 0 });
    render(() => <EChartsHost option={option} notMerge={false} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    setOption({ v: 1 });
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(2));

    expect(mocks.init).toHaveBeenCalledTimes(1);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.setOption).toHaveBeenLastCalledWith({ v: 1 }, false);
  });

  it("skips setOption for a rebuilt option whose optionKey is unchanged", async () => {
    const [option, setOption] = createSignal<unknown>({ v: 0 });
    const [optionKey, setOptionKey] = createSignal("a");
    render(() => <EChartsHost option={option} optionKey={optionKey()} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    // A poll rebuilds the option object from fresh arrays: same content key.
    setOption({ v: 0, rebuilt: true });
    expect(mocks.setOption).toHaveBeenCalledTimes(1);

    // A real content change (key moves) still pushes the latest option.
    setOption({ v: 1 });
    setOptionKey("b");
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(2));
    expect(mocks.setOption).toHaveBeenLastCalledWith({ v: 1 }, true);
  });

  it("applies the first keyed option once on init even when the key repeats later", async () => {
    deferredLoad();
    const option = { v: 0 };
    render(() => <EChartsHost option={() => option} optionKey="same" data-testid="host-chart" />);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));

    FakeResizeObserver.instances[0]!.emit(320, 200);
    resolveLoad?.();
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
    expect(mocks.setOption).toHaveBeenCalledWith(option, true);
  });

  it("defers loading while the option is empty", async () => {
    const [option, setOption] = createSignal<unknown>(null);
    render(() => <EChartsHost option={option} data-testid="host-chart" />);
    await Promise.resolve();
    expect(mocks.load).not.toHaveBeenCalled();

    setOption({ v: 1 });
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledWith({ v: 1 }, true));
  });

  it("binds, replaces and removes the click handler by identity", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const [handler, setHandler] = createSignal<(params: unknown) => void>(first);
    render(() => <EChartsHost option={() => ({ v: 0 })} onClick={handler()} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    expect(mocks.on).toHaveBeenCalledWith("click", first);

    setHandler(() => second);
    expect(mocks.off).toHaveBeenCalledWith("click", first);
    expect(mocks.on).toHaveBeenLastCalledWith("click", second);

    setHandler(() => undefined as unknown as (params: unknown) => void);
    expect(mocks.off).toHaveBeenCalledWith("click", second);
  });

  it("resizes from the observer and the window listener, then tears both down", async () => {
    const { unmount } = render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
    expect(mocks.resize).not.toHaveBeenCalled();
    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(1);
    expect(mocks.resize).toHaveBeenCalledWith();

    const observer = FakeResizeObserver.instances[0]!;
    observer.emit(400, 240);
    expect(mocks.resize).toHaveBeenCalledTimes(1);
    flushRaf();
    expect(mocks.resize).toHaveBeenLastCalledWith({ width: 400, height: 240 });

    window.dispatchEvent(new Event("resize"));
    expect(mocks.resize).toHaveBeenCalledTimes(2);
    flushRaf();
    expect(mocks.resize).toHaveBeenLastCalledWith();

    unmount();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    expect(mocks.dispose).toHaveBeenCalledTimes(1);

    mocks.resize.mockClear();
    observer.emit(500, 300);
    window.dispatchEvent(new Event("resize"));
    flushRaf();
    expect(mocks.resize).not.toHaveBeenCalled();
  });

  it("measures the live container on window resize after the observer cached a size", async () => {
    render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
    flushRaf();

    mocks.resize.mockClear();
    FakeResizeObserver.instances[0]!.emit(400, 240);
    expect(mocks.resize).not.toHaveBeenCalled();
    flushRaf();
    expect(mocks.resize).toHaveBeenLastCalledWith({ width: 400, height: 240 });

    mocks.resize.mockClear();
    window.dispatchEvent(new Event("resize"));
    expect(mocks.resize).not.toHaveBeenCalled();
    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(1);
    expect(mocks.resize).toHaveBeenCalledWith();
  });

  it("coalesces rapid resizes into one frame and cancels the pending frame on dispose", async () => {
    const { unmount } = render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    const observer = FakeResizeObserver.instances[0]!;
    observer.emit(320, 200);
    observer.emit(360, 220);
    expect(mocks.resize).not.toHaveBeenCalled();
    expect(mockRafQueue.size).toBe(1);

    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(1);
    expect(mocks.resize).toHaveBeenCalledWith({ width: 360, height: 220 });

    observer.emit(400, 240);
    expect(mockRafQueue.size).toBe(1);

    unmount();
    expect(mockCancelRaf).toHaveBeenCalled();
    expect(mockRafQueue.size).toBe(0);

    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(1);
  });

  it("resizes once for repeated identical observer entries and again on a real size change", async () => {
    render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
    const observer = FakeResizeObserver.instances[0]!;

    observer.emit(320, 200);
    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(1);
    expect(mocks.resize).toHaveBeenLastCalledWith({ width: 320, height: 200 });

    // The same box re-delivered after an unrelated layout pass: no re-layout.
    observer.emit(320, 200);
    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(1);

    // A real size change still goes through exactly once.
    observer.emit(400, 240);
    flushRaf();
    expect(mocks.resize).toHaveBeenCalledTimes(2);
    expect(mocks.resize).toHaveBeenLastCalledWith({ width: 400, height: 240 });
  });

  it("warns on a throwing resize, still notifies onReady, and retries the same box", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const onReady = vi.fn();
      const failure = new Error("transient resize failure");
      mocks.resize.mockImplementationOnce(() => {
        throw failure;
      });
      render(() => (
        <EChartsHost option={() => ({ v: 0 })} onReady={onReady} data-testid="host-chart" />
      ));
      await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
      flushRaf();
      expect(warn).toHaveBeenCalledWith("[EChartsHost] resize failed for host-chart", failure);
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(onReady).toHaveBeenCalledWith(mocks.instance);

      const observer = FakeResizeObserver.instances[0]!;
      observer.emit(400, 240);
      mocks.resize.mockImplementationOnce(() => {
        throw failure;
      });
      flushRaf();
      expect(mocks.resize).toHaveBeenLastCalledWith({ width: 400, height: 240 });
      expect(warn).toHaveBeenCalledTimes(2);

      // A failed resize must not record the box as applied: the next entry retries.
      observer.emit(400, 240);
      flushRaf();
      expect(mocks.resize).toHaveBeenCalledTimes(3);
      expect(mocks.resize).toHaveBeenLastCalledWith({ width: 400, height: 240 });
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
      mocks.resize.mockReset();
    }
  });

  it("warns on a throwing live-measured window resize without breaking the instance", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const failure = new Error("window resize failure");
      render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
      await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
      flushRaf();

      mocks.resize.mockImplementationOnce(() => {
        throw failure;
      });
      window.dispatchEvent(new Event("resize"));
      flushRaf();
      expect(mocks.resize).toHaveBeenLastCalledWith();
      expect(warn).toHaveBeenCalledWith("[EChartsHost] resize failed for host-chart", failure);

      window.dispatchEvent(new Event("resize"));
      flushRaf();
      expect(mocks.resize).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      mocks.resize.mockReset();
    }
  });

  it("does not initialize or dispose when a load settles after unmount", async () => {
    deferredLoad();
    const { unmount } = render(() => <EChartsHost option={() => ({ v: 0 })} />);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));

    unmount();
    resolveLoad?.();
    await Promise.resolve();

    expect(mocks.init).not.toHaveBeenCalled();
    expect(mocks.dispose).not.toHaveBeenCalled();
  });

  it("does not initialize when its element was removed from the DOM before load", async () => {
    deferredLoad();
    render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));

    screen.getByTestId("host-chart").remove();
    resolveLoad?.();
    await Promise.resolve();

    expect(mocks.init).not.toHaveBeenCalled();
    expect(mocks.setOption).not.toHaveBeenCalled();
  });

  it("retries the lazy load after a detached mount is appended (storybook harness)", async () => {
    // solidStory mounts into a detached div and Storybook appends it later;
    // the option effect fires while !isConnected and never re-runs.
    const host = document.createElement("div");
    const dispose = solidRender(
      () => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />,
      host,
    );
    try {
      // A macrotask tick flushes the mount effect; the retry poll is slower.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(host.querySelector('[data-testid="host-chart"]')?.isConnected).toBe(false);
      expect(mocks.load).not.toHaveBeenCalled();
      expect(mocks.init).not.toHaveBeenCalled();

      document.body.appendChild(host);
      await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
      expect(mocks.init).toHaveBeenCalledTimes(1);
      expect(mocks.load).toHaveBeenCalledTimes(1);
    } finally {
      try {
        dispose();
      } finally {
        host.remove();
      }
    }
  });

  it("initializes when the element reconnects after the load settled while detached", async () => {
    deferredLoad();
    render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));

    const el = screen.getByTestId("host-chart");
    try {
      el.remove();
      resolveLoad?.();
      await Promise.resolve();
      expect(mocks.init).not.toHaveBeenCalled();

      document.body.appendChild(el);
      await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));
      // The settled load is re-entered once (the real loader caches its promise,
      // so the chunk still loads once) and init happens exactly once.
      expect(mocks.load).toHaveBeenCalledTimes(2);
      expect(mocks.init).toHaveBeenCalledTimes(1);
    } finally {
      // The node was moved out of the render container, so the root dispose
      // cannot remove it; take it out of the body explicitly.
      el.remove();
    }
  });

  it("initializes with the requested renderer (svg parity)", async () => {
    render(() => <EChartsHost option={() => ({ v: 0 })} renderer="svg" data-testid="host-chart" />);
    await waitFor(() => expect(mocks.init).toHaveBeenCalledTimes(1));
    expect(mocks.init).toHaveBeenCalledWith(expect.anything(), undefined, { renderer: "svg" });
  });

  it("keeps the EChartSolid alias's accessor option and dispose behavior", async () => {
    const { unmount } = render(() => (
      <EChartSolid option={() => ({ v: 1 })} data-testid="solid-chart" />
    ));
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledWith({ v: 1 }, true));
    expect(screen.getByTestId("solid-chart")).toHaveClass("w-full");

    unmount();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("forwards class, style and data-testid to its single container", async () => {
    render(() => (
      <EChartsHost
        option={() => ({ v: 0 })}
        class="my-chart"
        style={{ height: "148px", width: "100%" }}
        data-testid="host-chart"
      />
    ));
    const el = screen.getByTestId("host-chart");
    expect(el).toHaveClass("my-chart");
    expect(el.style.height).toBe("148px");
    expect(el.style.width).toBe("100%");
  });

  it("exposes the chart as a focusable image named after its test id by default", () => {
    render(() => <EChartsHost option={() => ({ v: 0 })} data-testid="host-chart" />);
    const el = screen.getByRole("img", { name: "host-chart" });
    expect(el).toBe(screen.getByTestId("host-chart"));
    expect(el).toHaveAttribute("tabindex", "0");
  });

  it("uses the explicit label and description when the caller supplies them", () => {
    render(() => (
      <EChartsHost
        option={() => ({ v: 0 })}
        label="Implied volatility skew"
        describedBy="skew-help"
        data-testid="host-chart"
      />
    ));
    const el = screen.getByRole("img", { name: "Implied volatility skew" });
    expect(el).toHaveAttribute("tabindex", "0");
    expect(el).toHaveAttribute("aria-describedby", "skew-help");
  });
});

interface ProbeOption {
  xAxis: Record<string, unknown>;
  yAxis: Record<string, unknown>;
  series: Array<Record<string, unknown>>;
}

describe("EChartsHost option update probe", () => {
  const sharedXAxis = { type: "category", data: ["a", "b"] };
  const sharedYAxis = { type: "value" };
  const sharedItemStyle = { color: "currentColor" };
  const initialOption: ProbeOption = {
    xAxis: sharedXAxis,
    yAxis: sharedYAxis,
    series: [{ type: "candlestick", name: "Price", itemStyle: sharedItemStyle, data: [[1, 2, 3, 4]] }],
  };
  const withSeriesData = (previous: ProbeOption, data: number[][]): ProbeOption => ({
    ...previous,
    series: [{ ...previous.series[0]!, data }],
  });

  it("probe: five price-only ticks on the default path merge instead of replacing", async () => {
    const [option, setOption] = createSignal<Record<string, unknown>>(initialOption);
    render(() => <EChartsHost option={option} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    let current = initialOption;
    for (let i = 1; i <= 5; i += 1) {
      current = withSeriesData(current, [[i, i + 1, i + 2, i + 3]]);
      setOption(current);
    }

    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(6));
    expect(mocks.setOption.mock.calls[0]).toEqual([initialOption, true]);
    for (const call of mocks.setOption.mock.calls.slice(1)) {
      expect(call[1]).toEqual({ notMerge: false, lazyUpdate: true });
      expect(call[0]).toEqual({ series: [{ data: expect.any(Array) }] });
    }
    // No dispose/re-init churn for the tick stream.
    expect(mocks.init).toHaveBeenCalledTimes(1);
    expect(mocks.dispose).not.toHaveBeenCalled();
  });

  it("probe: explicit notMerge keeps the legacy full-replace count (before)", async () => {
    const [option, setOption] = createSignal<Record<string, unknown>>(initialOption);
    render(() => <EChartsHost option={option} notMerge={true} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    let current = initialOption;
    for (let i = 1; i <= 5; i += 1) {
      current = withSeriesData(current, [[i, i + 1, i + 2, i + 3]]);
      setOption(current);
    }

    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(6));
    for (const call of mocks.setOption.mock.calls) expect(call[1]).toBe(true);
  });

  it("probe: an option rebuilt with unchanged leaves paints nothing", async () => {
    const [option, setOption] = createSignal<Record<string, unknown>>(initialOption);
    render(() => <EChartsHost option={option} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    let current = initialOption;
    for (let i = 0; i < 5; i += 1) {
      // Fresh wrapper objects, same leaves: a memo-less parent rebuild.
      current = { xAxis: sharedXAxis, yAxis: sharedYAxis, series: [{ ...current.series[0]! }] };
      setOption(current);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.setOption).toHaveBeenCalledTimes(1);
  });

  it("probe: a structural change after a merge still takes the replace path", async () => {
    const [option, setOption] = createSignal<Record<string, unknown>>(initialOption);
    render(() => <EChartsHost option={option} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    setOption(withSeriesData(initialOption, [[9, 9, 9, 9]]));
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(2));
    expect(mocks.setOption.mock.calls[1]![1]).toEqual({ notMerge: false, lazyUpdate: true });

    const restructured: ProbeOption = {
      xAxis: { ...sharedXAxis },
      yAxis: sharedYAxis,
      series: [{ ...initialOption.series[0]!, data: [[8, 8, 8, 8]] }],
    };
    setOption(restructured);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(3));
    expect(mocks.setOption.mock.calls[2]).toEqual([restructured, true]);
  });

  it("probe: series shape changes are never merged", async () => {
    const [option, setOption] = createSignal<Record<string, unknown>>(initialOption);
    render(() => <EChartsHost option={option} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    const extraSeries: ProbeOption = {
      ...initialOption,
      series: [...initialOption.series, { type: "line", data: [1, 2] }],
    };
    setOption(extraSeries);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(2));
    expect(mocks.setOption.mock.calls[1]).toEqual([extraSeries, true]);

    const restyled: ProbeOption = {
      ...extraSeries,
      series: [{ ...extraSeries.series[0]!, itemStyle: { color: "gray" } }, extraSeries.series[1]!],
    };
    setOption(restyled);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(3));
    expect(mocks.setOption.mock.calls[2]).toEqual([restyled, true]);
  });

  it("probe: pattern mini-chart revalidation merges series data", async () => {
    const candles = UTC_CANDLES;
    const trendlines = [
      [
        { t: candles[0]!.t, price: 101 },
        { t: candles[3]!.t, price: 106 },
      ],
    ];
    const build = (hit: typeof UTC_HIT) =>
      buildPatternChartOption({ candles, hit, trendlines, compact: true });
    const [option, setOption] = createSignal<Record<string, unknown>>(build(UTC_HIT));
    render(() => <EChartsHost option={option} data-testid="host-chart" />);
    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(1));

    for (let i = 1; i <= 5; i += 1) {
      // A revalidated hit DTO: same geometry, new object identity.
      setOption(build({ ...UTC_HIT, confidence: 70 + i }));
    }

    await waitFor(() => expect(mocks.setOption).toHaveBeenCalledTimes(6));
    const merged = mocks.setOption.mock.calls.slice(1);
    for (const call of merged) expect(call[1]).toEqual({ notMerge: false, lazyUpdate: true });
    const patch = merged[0]![0] as { series: Array<{ data: unknown }> };
    const full = build(UTC_HIT) as { series: Array<{ data: unknown }> };
    expect(patch.series.map((s) => s.data)).toEqual(full.series.map((s) => s.data));
  });
});

describe("benign ResizeObserver error guard", () => {
  const benignMessage = "ResizeObserver loop completed with undelivered notifications.";
  const registered = new Set<EventListenerOrEventListenerObject>();

  async function loadEntryModule() {
    if (!document.getElementById("app")) {
      const root = document.createElement("div");
      root.id = "app";
      document.body.appendChild(root);
    }
    const addListener = vi.spyOn(window, "addEventListener");
    vi.resetModules();
    // Importing the entry module must not mount the real App in this test.
    vi.doMock("solid-js/web", async (importOriginal) => ({
      ...(await importOriginal<typeof import("solid-js/web")>()),
      render: vi.fn(),
    }));
    vi.doMock("../../App", () => ({ default: () => null }));
    const entry = await import("../../main");
    const calls = addListener.mock.calls;
    addListener.mockRestore();
    const errorHandlers = calls.filter(([type]) => type === "error").map(([, handler]) => handler);
    for (const handler of errorHandlers) registered.add(handler);
    return { entry, calls, errorHandlers };
  }

  afterEach(() => {
    for (const handler of registered) window.removeEventListener("error", handler);
    registered.clear();
    document.getElementById("app")?.remove();
    vi.doUnmock("solid-js/web");
    vi.doUnmock("../../App");
    vi.resetModules();
  });

  it("matches only the exact benign ResizeObserver message on message or error.message", async () => {
    const { entry } = await loadEntryModule();
    expect(entry.isBenignResizeObserverError({ message: benignMessage })).toBe(true);
    expect(entry.isBenignResizeObserverError({ error: new Error(benignMessage) })).toBe(true);
    expect(
      entry.isBenignResizeObserverError({ message: "ResizeObserver loop limit exceeded" }),
    ).toBe(false);
    expect(entry.isBenignResizeObserverError({ message: "boom", error: new Error("boom") })).toBe(
      false,
    );
    expect(entry.isBenignResizeObserverError({})).toBe(false);
  });

  it("prevents only the benign browser error event and does not bind unhandledrejection", async () => {
    const { calls, errorHandlers } = await loadEntryModule();
    expect(calls.filter(([type]) => type === "error")).toHaveLength(1);
    expect(calls.some(([type]) => type === "unhandledrejection")).toBe(false);

    const laterListener = vi.fn();
    window.addEventListener("error", laterListener);
    try {
      const benign = new ErrorEvent("error", { message: benignMessage, cancelable: true });
      window.dispatchEvent(benign);
      expect(benign.defaultPrevented).toBe(true);
      // A later listener (like Vite's dev client) must not see the benign event.
      expect(laterListener).not.toHaveBeenCalled();

      const viaErrorObject = new ErrorEvent("error", {
        error: new Error(benignMessage),
        cancelable: true,
      });
      window.dispatchEvent(viaErrorObject);
      expect(viaErrorObject.defaultPrevented).toBe(true);
      expect(laterListener).not.toHaveBeenCalled();

      const other = new ErrorEvent("error", { message: "real failure", cancelable: true });
      window.dispatchEvent(other);
      expect(other.defaultPrevented).toBe(false);
      expect(laterListener).toHaveBeenCalledTimes(1);
      expect(errorHandlers).toHaveLength(1);
    } finally {
      window.removeEventListener("error", laterListener);
    }
  });
});
