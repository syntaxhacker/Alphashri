// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { OI_CALL, OI_PUT, TEXT_MUTED } from "@/ui/palette";
import { cellFill, cellOpacity, formatWindowLabel } from "./NiftyOiHeatmap.format";
import { clockMinutes, computeFlipX, createHeatmapScale, strikeLabels } from "./NiftyOiHeatmap.geometry";

const dir = resolve(process.cwd(), "src/pages/report");
const source = (name: string) => readFileSync(resolve(dir, name), "utf8");
const lines = (name: string) => source(name).split("\n").length;

const FACADE = "NiftyOiHeatmap.tsx";
const MODULES = [
  "NiftyOiHeatmap.geometry.ts",
  "NiftyOiHeatmap.format.ts",
  "NiftyOiHeatmap.legend.tsx",
  "NiftyOiHeatmap.overlay.tsx",
] as const;
const LINE_BUDGET = 500;

describe("NiftyOiHeatmap decomposition", () => {
  test("every module stays under the line budget", () => {
    expect(lines(FACADE), `${FACADE} grew past ${LINE_BUDGET} lines`).toBeLessThan(LINE_BUDGET);
    for (const module of MODULES) {
      expect(lines(module), `${module} grew past ${LINE_BUDGET} lines`).toBeLessThan(LINE_BUDGET);
    }
  });

  test("facade keeps the stable public export", () => {
    const facade = source(FACADE);
    expect(facade).toContain("export function NiftyOiHeatmap(");
    const paletteExport = facade.match(/export \{([\s\S]*?)\} from "@\/ui\/palette"/);
    expect(paletteExport, "missing palette re-export block").not.toBeNull();
    for (const symbol of ["HEATMAP_CE", "HEATMAP_FLIP", "HEATMAP_MP", "HEATMAP_PE", "HEATMAP_SPOT"]) {
      expect(paletteExport?.[1], `missing re-export: ${symbol}`).toContain(symbol);
    }
  });

  test("each module keeps its stated responsibility", () => {
    const responsibilities: Record<string, string> = {
      "NiftyOiHeatmap.geometry.ts": "export function createHeatmapScale",
      "NiftyOiHeatmap.format.ts": "export function cellFill",
      "NiftyOiHeatmap.legend.tsx": "export function HeatmapLegend",
      "NiftyOiHeatmap.overlay.tsx": "export function HeatmapOverlay",
    };
    for (const module of MODULES) {
      expect(source(module), `${module} lost its responsibility`).toContain(responsibilities[module]);
    }
  });

  test("facade delegates to every module instead of re-inlining them", () => {
    const facade = source(FACADE);
    for (const module of MODULES) {
      expect(facade, `facade no longer imports ${module}`).toContain(`./${module.replace(/\.(ts|tsx)$/, "")}"`);
    }
    const overlay = source("NiftyOiHeatmap.overlay.tsx");
    expect(overlay).toContain("ctx.fillRect(");
    expect(overlay).toContain('data-testid="nifty-heatmap-spotline"');
    expect(source("NiftyOiHeatmap.legend.tsx")).toContain('data-testid="nifty-heatmap-legend"');
    expect(facade).not.toContain("ctx.fillRect(");
    expect(facade).not.toContain('data-testid="nifty-heatmap-spotline"');
    expect(facade).not.toContain('data-testid="nifty-heatmap-legend"');
  });
});

describe("decomposed heatmap helpers", () => {
  test("geometry keeps the exact viewBox mapping", () => {
    const scale = createHeatmapScale({
      vbW: 1000,
      vbH: 180,
      padL: 64,
      strikes: [100, 200, 300],
      cols: 4,
    });
    expect(scale.gridW).toBe(936);
    expect(scale.gridH).toBe(150);
    expect(scale.cellW).toBe(234);
    expect(scale.cellH).toBe(50);
    expect(scale.xOf(0)).toBe(181);
    expect(scale.xOf(3)).toBe(883);
    expect(scale.yOf(300)).toBe(0);
    expect(scale.yOf(100)).toBe(150);
    expect(scale.rowOf(200)).toBe(1);
  });

  test("axis helpers keep bare HH:MM parsing and the flow-flip guide", () => {
    expect(clockMinutes("09:15")).toBe(555);
    expect(clockMinutes("09:15:30")).toBeNull();
    const buckets = [{ startLabel: "09:15" }] as never;
    expect(computeFlipX("2026-10-23T09:25:00", buckets, 5, () => 181)).toEqual({
      x: 181,
      label: "09:25",
    });
    expect(computeFlipX("2026-10-23T09:05:00", buckets, 5, () => 181)).toBeNull();
    expect(strikeLabels([25600, 25700, 25800]).showAll).toBe(false);
    expect(strikeLabels([25650, 25750]).showAll).toBe(true);
  });

  test("strike labels thin to the rendered height and keep endpoints", () => {
    const strikes = Array.from({ length: 21 }, (_, i) => 25_000 + i * 50);
    const every100 = Array.from({ length: 11 }, (_, i) => 25_000 + i * 100);

    // Tall panes (measured ≥180px, incl. the unmeasured 180 fallback and
    // the 240/380 viewBox heights) keep the legacy every-100pt set.
    expect(strikeLabels(strikes, 240)).toEqual({ every: every100, showAll: false });
    expect(strikeLabels(strikes, 180)).toEqual({ every: every100, showAll: false });
    expect(strikeLabels(strikes)).toEqual({ every: every100, showAll: false });

    // ~53px summary canvas: gridH is 23px, so the set thins to the
    // endpoints — and the max endpoint is then dropped (<90px rule): its
    // centre would sit at cellH/2 ≈ 0.5px from the top edge, rendering
    // half-clipped. Only the crisp min label survives; the readout line
    // still states the walls.
    expect(strikeLabels(strikes, 53)).toEqual({
      every: [25_000],
      showAll: false,
    });
    expect(strikeLabels(strikes, 89).every).not.toContain(26_000);

    // ~90px rendered height: a reduced, evenly spread set with ≥11px
    // between label centres (12px font floor).
    const mid = strikeLabels(strikes, 90);
    expect(mid.showAll).toBe(false);
    expect(mid.every).toHaveLength(5);
    expect(mid.every[0]).toBe(25_000);
    expect(mid.every[mid.every.length - 1]).toBe(26_000);
    const scale = createHeatmapScale({
      vbW: 420,
      vbH: 90,
      padL: 64,
      strikes,
      cols: 4,
    });
    const centres = mid.every.map((s) => scale.rowOf(s) * scale.cellH + scale.cellH / 2);
    for (let i = 1; i < centres.length; i++) {
      expect(Math.abs(centres[i] - centres[i - 1])).toBeGreaterThanOrEqual(11);
    }

    // No round-hundred strikes: the showAll set thins the same way.
    const offset = [25_050, 25_150, 25_250, 25_350, 25_450];
    expect(strikeLabels(offset, 240)).toEqual({ every: [], showAll: true });
    expect(strikeLabels(offset, 53)).toEqual({
      every: [25_050],
      showAll: false,
    });

    // Degenerate heights never emit an overlapping stack.
    expect(strikeLabels(strikes, 30).every).toHaveLength(1);
    expect(strikeLabels([], 240)).toEqual({ every: [], showAll: false });
  });

  test("formatting keeps cell colours, opacity floor and window labels", () => {
    expect(cellFill("ce")).toBe(OI_CALL);
    expect(cellFill("pe")).toBe(OI_PUT);
    expect(cellFill("flat")).toBe(TEXT_MUTED);
    expect(cellFill("other")).toBe("transparent");
    expect(cellOpacity("flat", 1)).toBe(0.14);
    expect(cellOpacity("ce", 0)).toBe(0.22);
    expect(cellOpacity("ce", 2)).toBe(1);
    expect(formatWindowLabel(2, 10)).toBe("±2 STRIKES");
    expect(formatWindowLabel(0, 1)).toBe("1 STRIKE");
  });
});
