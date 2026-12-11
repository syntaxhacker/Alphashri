// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { loadEcharts } from "./loadEcharts";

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

beforeEach(() => {
  delete (window as any).echarts;
});

afterEach(() => {
  delete (window as any).echarts;
});

describe("loadEcharts", () => {
  it("imports the modular registration and caches the lib on window", async () => {
    const lib = await loadEcharts();
    expect(lib).toMatchObject({ version: "6.0.0", init: expect.any(Function) });
    expect(lib.graphic).toBeDefined();
    expect(lib.util).toBeDefined();
    expect((window as any).echarts).toBe(lib);
  });

  it("registers every inventoried chart/component/renderer installer once", async () => {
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
    const first = await loadEcharts();
    const second = await loadEcharts();
    expect(second).toBe(first);
  });
});
