/**
 * Full modular ECharts registration. Loaded only via the dynamic
 * `import("./echartsRegistration")` in `loadEcharts`, so Vite keeps this
 * (and the modular echarts pieces it pulls in) in lazy chunks instead of
 * the entry bundle. Replaces the former full `import("echarts")`.
 * The mini/preview/trend consumers use the minimal sibling registration in
 * `echartsRegistrationMini` instead; this full set is the superset that
 * treemap/payoff/RRG-class and generic-host consumers need. `use()` dedupes
 * installers by identity, so registering this after the mini set on the same
 * core namespace only adds the missing pieces.
 *
 * Registration list is the inventory of features actually used by option
 * builders repo-wide (series `type:` literals + top-level option keys):
 * - Charts: bar, boxplot, candlestick, chord, heatmap, line, pie, sankey,
 *   scatter, treemap (no radar/gauge/custom/effectScatter/graph/map/... anywhere).
 * - Components: aria (sector history visuals), axisPointer (tooltip/link),
 *   dataZoom inside+slider (via DataZoomComponent), graphic (payoff/RRG
 *   captions), grid, legend plain+scroll (via LegendComponent), markArea,
 *   markLine, markPoint, polar (angle/radius axes for the radial bar),
 *   title (buildChartOption), toolbox (RSI×ADX restore), tooltip,
 *   visualMap continuous+piecewise (via VisualMapComponent).
 * - Renderers: canvas everywhere, plus SVG because IVSkewChart passes
 *   `renderer="svg"` to EChartsHost.
 * `echarts/core` itself re-exports `graphic`, `util`, `connect`,
 * `registerTheme`, `use`, `version`, etc., so the returned lib keeps the
 * full-bundle public shape callers relied on.
 */
import * as echarts from "echarts/core";
import {
  BarChart,
  BoxplotChart,
  CandlestickChart,
  ChordChart,
  HeatmapChart,
  LineChart,
  PieChart,
  SankeyChart,
  ScatterChart,
  TreemapChart,
} from "echarts/charts";
import {
  AriaComponent,
  AxisPointerComponent,
  DataZoomComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  PolarComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";

echarts.use([
  BarChart,
  BoxplotChart,
  CandlestickChart,
  ChordChart,
  HeatmapChart,
  LineChart,
  PieChart,
  SankeyChart,
  ScatterChart,
  TreemapChart,
  AriaComponent,
  AxisPointerComponent,
  DataZoomComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  PolarComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer,
  SVGRenderer,
]);

export default echarts;
