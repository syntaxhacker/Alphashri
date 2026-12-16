/**
 * Minimal ECharts registration for the mini/preview/trend consumers, loaded
 * only via the dynamic `import("./echartsRegistrationMini")` in
 * `loadEchartsMini`, so Vite keeps it (and only the pieces below) in the
 * lazy `echarts-minis` chunk instead of the full registry.
 *
 * Inventory (grep-verified series `type:` literals + top-level option keys):
 * - PatternMiniChart (compact): candlestick + line (`buildPatternChartOption`
 *   with `compact: true`, plus its line-only fallback), grid, hidden tooltip.
 * - Hover/Expanded previews (`buildChartOption`): candlestick + line (ORB /
 *   pivot / 52W), grid, axis tooltip, and — for the expanded size only —
 *   title, legend, inside dataZoom and markLine reference levels.
 * - TrendAlignmentView: scatter (+ logo overlay), grid, item tooltip,
 *   toolbox restore, inside+slider dataZoom, markLine (SMA200 / 0% guides).
 * No bar series and no SVG renderer anywhere in this set (SVG is used only
 * by OIAnalysis / IVSkewChart, which stay on the full registry).
 * `echarts/core` `use()` dedupes installers by identity, so a later full
 * registration on the same core namespace only adds the missing pieces.
 */
import * as echarts from "echarts/core";
import { CandlestickChart, LineChart, ScatterChart } from "echarts/charts";
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  CandlestickChart,
  LineChart,
  ScatterChart,
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  CanvasRenderer,
]);

export default echarts;
