// @vitest-environment node
/**
 * Perf guard for the report route's lazy boundaries. The shell is the largest
 * JS chunk; a static import from it (or from the saved-config parser) to a
 * panel registry drags the whole chart/walls/flow/chain/window-desk graph back
 * onto the critical path. These assertions fail if a refactor re-couples it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const dir = resolve(process.cwd(), "src/pages/report");
const source = (name: string) => readFileSync(resolve(dir, name), "utf8");
const staticImport = (name: string, target: string) =>
  new RegExp(`^import[^\\n]*from "\\./${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "m").test(
    source(name),
  );
const lazyImport = (name: string, target: string) =>
  new RegExp(`import\\("\\./${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\)`).test(source(name));

describe("report route lazy boundaries", () => {
  test("saved-config parsing reads the key list without the panel registry", () => {
    expect(staticImport("reportWindowConfig.ts", "reportWindowPanels")).toBe(false);
    expect(source("reportWindowConfig.ts")).toContain("REPORT_WINDOW_TYPES");
  });

  test("the shell lazy-loads the window desk and dock-tab panels", () => {
    for (const target of ["ReportWindowDesk", "NiftyFuturesPanel", "NiftyItmPeFlow"]) {
      expect(staticImport("NiftyReportShell.tsx", target), target).toBe(false);
      expect(lazyImport("NiftyReportShell.tsx", target), target).toBe(true);
    }
  });

  test("the toolbar lazy-loads the alert log and the positions table", () => {
    expect(staticImport("ReportToolbar.tsx", "ReportAlertPanel")).toBe(false);
    expect(lazyImport("ReportToolbar.tsx", "ReportAlertPanel")).toBe(true);
    expect(staticImport("NiftyPositionsDrawer.tsx", "NiftyPositionsDrawer.body")).toBe(false);
    expect(lazyImport("NiftyPositionsDrawer.tsx", "NiftyPositionsDrawer.body")).toBe(true);
    expect(source("NiftyPositionsDrawer.tsx")).not.toContain('from "@/components/common/TanStackTable"');
  });

  test("overlay-only panels stay dynamic imports", () => {
    for (const target of ["NiftyDoiHeatmap", "NiftyIvSkew", "NiftyFlowStrip", "NiftyChartPanel"]) {
      expect(staticImport("ReportOverlays.tsx", target), target).toBe(false);
      expect(lazyImport("ReportOverlays.tsx", target), target).toBe(true);
    }
  });
});
