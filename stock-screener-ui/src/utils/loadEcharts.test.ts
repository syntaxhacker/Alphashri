// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => {
  const installer = (label: string) => {
    const fn = () => {};
    Object.defineProperty(fn, "name", { value: label });
    return fn;
  };
  const fromLabels = (labels: string[]) =>
    Object.fromEntries(labels.map((label) => [label, installer(label)]));
  return {
    use: vi.fn(),
    charts: fromLabels([
      "BarChart",
      "BoxplotChart",
      "CandlestickChart",
      "ChordChart",
      "HeatmapChart",
      "LineChart",
      "PieChart",
      "SankeyChart",
      "ScatterChart",
      "TreemapChart",
    ]),
    components: fromLabels([
      "AriaComponent",
      "AxisPointerComponent",
      "DataZoomComponent",
      "GraphicComponent",
      "GridComponent",
      "LegendComponent",
      "MarkAreaComponent",
      "MarkLineComponent",
      "MarkPointComponent",
      "PolarComponent",
      "TitleComponent",
      "ToolboxComponent",
      "TooltipComponent",
      "VisualMapComponent",
    ]),
    renderers: fromLabels(["CanvasRenderer", "SVGRenderer"]),
  };
});

vi.mock("echarts/core", () => ({
  version: "6.0.0",
  init: vi.fn(),
  use: mocks.use,
  registerTheme: vi.fn(),
  graphic: {},
  util: {},
}));

vi.mock("echarts/charts", () => mocks.charts);
vi.mock("echarts/components", () => mocks.components);
vi.mock("echarts/renderers", () => mocks.renderers);

// The mini set is exactly what the mini/preview/trend option builders emit:
// candlestick+line (pattern minis, previews), scatter (trend), grid +
// tooltip/axisPointer, markLine, dataZoom (inside+slider), toolbox restore,
// and title+legend for the expanded preview size.
const MINI_CHARTS = ["CandlestickChart", "LineChart", "ScatterChart"];
const MINI_COMPONENTS = [
  "AxisPointerComponent",
  "DataZoomComponent",
  "GridComponent",
  "LegendComponent",
  "MarkLineComponent",
  "TitleComponent",
  "ToolboxComponent",
  "TooltipComponent",
];
const byLabel = (group: Record<string, unknown>, labels: string[]) =>
  labels.map((label) => group[label]);

async function freshLoader() {
  vi.resetModules();
  mocks.use.mockClear();
  delete (window as any).echarts;
  return import("./loadEcharts");
}

beforeEach(() => {
  delete (window as any).echarts;
});

afterEach(() => {
  delete (window as any).echarts;
});

describe("loadEcharts (full)", () => {
  it("imports the modular registration and caches the lib on window", async () => {
    const { loadEcharts } = await freshLoader();
    const lib = await loadEcharts();
    expect(lib).toMatchObject({ version: "6.0.0", init: expect.any(Function) });
    expect(lib.graphic).toBeDefined();
    expect(lib.util).toBeDefined();
    expect((window as any).echarts).toBe(lib);
  });

  it("registers every inventoried chart/component/renderer installer once", async () => {
    const { loadEcharts } = await freshLoader();
    await loadEcharts();
    expect(mocks.use).toHaveBeenCalledTimes(1);
    const registered = mocks.use.mock.calls[0][0] as unknown[];
    const expected = [
      ...Object.values(mocks.charts),
      ...Object.values(mocks.components),
      ...Object.values(mocks.renderers),
    ];
    expect(registered).toHaveLength(expected.length);
    for (const installer of expected) expect(registered).toContain(installer);
  });

  it("returns the cached instance without re-importing", async () => {
    const { loadEcharts, loadEchartsFull } = await freshLoader();
    expect(loadEchartsFull).toBe(loadEcharts);
    const first = await loadEcharts();
    const second = await loadEcharts();
    expect(second).toBe(first);
    expect(mocks.use).toHaveBeenCalledTimes(1);
  });
});

describe("loadEchartsMini", () => {
  it("registers only the minimal subset for mini/preview/trend options", async () => {
    const { loadEchartsMini } = await freshLoader();
    const lib = await loadEchartsMini();
    expect(lib).toMatchObject({ version: "6.0.0", init: expect.any(Function) });
    expect((window as any).echarts).toBe(lib);
    expect(mocks.use).toHaveBeenCalledTimes(1);
    const registered = mocks.use.mock.calls[0][0] as unknown[];
    const expected = [
      ...byLabel(mocks.charts, MINI_CHARTS),
      ...byLabel(mocks.components, MINI_COMPONENTS),
      mocks.renderers.CanvasRenderer,
    ];
    expect(registered).toHaveLength(expected.length);
    for (const installer of expected) expect(registered).toContain(installer);
    // Full-only pieces must not be pulled in by the mini graph.
    for (const label of ["BarChart", "TreemapChart", "PieChart", "HeatmapChart"]) {
      expect(registered).not.toContain(mocks.charts[label]);
    }
    for (const label of ["VisualMapComponent", "GraphicComponent", "PolarComponent", "MarkAreaComponent", "MarkPointComponent", "AriaComponent"]) {
      expect(registered).not.toContain(mocks.components[label]);
    }
    expect(registered).not.toContain(mocks.renderers.SVGRenderer);
  });

  it("returns the cached mini instance without re-registering", async () => {
    const { loadEchartsMini } = await freshLoader();
    const first = await loadEchartsMini();
    const second = await loadEchartsMini();
    expect(second).toBe(first);
    expect(mocks.use).toHaveBeenCalledTimes(1);
  });

  it("full load after mini still registers the full set on the same lib", async () => {
    const { loadEcharts, loadEchartsMini } = await freshLoader();
    const miniLib = await loadEchartsMini();
    expect(mocks.use).toHaveBeenCalledTimes(1);

    const fullLib = await loadEcharts();
    expect(fullLib).toBe(miniLib);
    expect((window as any).echarts).toBe(fullLib);
    // Second `use()` call carries the full list; echarts dedupes installers
    // by identity, so re-registering the mini subset inside it is a no-op.
    expect(mocks.use).toHaveBeenCalledTimes(2);
    const fullRegistered = mocks.use.mock.calls[1][0] as unknown[];
    const expectedFull = [
      ...Object.values(mocks.charts),
      ...Object.values(mocks.components),
      ...Object.values(mocks.renderers),
    ];
    expect(fullRegistered).toHaveLength(expectedFull.length);
    for (const installer of expectedFull) expect(fullRegistered).toContain(installer);
  });

  it("mini after full returns the full lib without registering again", async () => {
    const { loadEcharts, loadEchartsMini } = await freshLoader();
    const fullLib = await loadEcharts();
    const miniLib = await loadEchartsMini();
    expect(miniLib).toBe(fullLib);
    expect(mocks.use).toHaveBeenCalledTimes(1);
  });
});

describe("preset window lib", () => {
  it("both variants return an externally preset window.echarts untouched", async () => {
    const { loadEcharts, loadEchartsMini } = await freshLoader();
    const preset = { init: vi.fn() };
    (window as any).echarts = preset;
    await expect(loadEchartsMini()).resolves.toBe(preset);
    await expect(loadEcharts()).resolves.toBe(preset);
    expect(mocks.use).not.toHaveBeenCalled();
  });
});
