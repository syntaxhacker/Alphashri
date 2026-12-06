/**
 * Dynamically loads ECharts once and caches it on `window`, shared by
 * `useChartInstance` and `useECharts` so the init logic isn't cloned.
 *
 * The dynamic import targets the local modular registration module (not the
 * full `echarts` entry) so only the chart/component/renderer pieces this app
 * uses are bundled, still in a lazy chunk. The registration module's default
 * export is the `echarts/core` namespace with installers registered via
 * `use()`, preserving the `lib.init`/`.graphic`/`.util` shape callers expect.
 */
export async function loadEcharts(): Promise<any> {
  if ((window as any).echarts) return (window as any).echarts;
  const mod = await import("./echartsRegistration");
  const lib = (mod as any).default ?? mod;
  (window as any).echarts = lib;
  return lib;
}
