// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { REPORT_FONT } from "./reportTokens";

// Source-level rhythm contract for the two shell-owned files. Their DOM
// contracts (section order, dock keys, lazy boundaries) live in the co-located
// layout suites; this file pins the spacing/type decisions that make the dense
// desk readable without touching the panels owned by other lanes.
const HERE = join(process.cwd(), "src/pages/report");
const SHELL = readFileSync(join(HERE, "NiftyReportShell.tsx"), "utf8");
const WORKSPACE = readFileSync(join(HERE, "ReportWorkspace.tsx"), "utf8");
const OVERLAYS = readFileSync(join(HERE, "ReportOverlays.tsx"), "utf8");

const LITERAL_SIZE =
  /text-\[(\d+(?:\.\d+)?)px\]|"font-size":\s*"(\d+(?:\.\d+)?)px"|font-size="(\d+(?:\.\d+)?)"/g;

function offenders(source: string): number[] {
  return [...source.matchAll(LITERAL_SIZE)]
    .map((m) => Number(m[1] ?? m[2] ?? m[3]))
    .filter((px) => px < REPORT_FONT.micro);
}

describe("Index Report shell/workspace readability rhythm", () => {
  test("no private type below the 12px floor", () => {
    expect(offenders(SHELL)).toEqual([]);
    expect(offenders(WORKSPACE)).toEqual([]);
  });

  test("the phone promotes the chart without hiding the decision or moving lazy boundaries", () => {
    // The decision strip owns a default-visible hero call; the shell keeps its
    // secondary disclosures deliberate instead of forcing them open/closed.
    expect(SHELL).not.toContain("nifty-verdict-disclosure']_[data-testid='nifty-live-tape-content']]:flex!");
    expect(SHELL).not.toContain("nifty-verdict-disclosure']_[data-testid='nifty-live-tape-toggle']]:hidden!");
    for (const rule of [
      "max-[600px]:[&_[data-testid='nifty-stat-strip']]:order-1",
      "max-[600px]:[&_[data-testid='nifty-main-row']]:order-2",
      "max-[600px]:order-3",
      "min-[1200px]:[&_[data-testid='nifty-stat-strip']]:-order-3",
      "data-report-order=\"chart\"",
    ]) {
      expect(SHELL + WORKSPACE, `chart-first order: ${rule}`).toContain(rule);
    }
    for (const id of ["nifty-stat-strip", "nifty-main-row"]) {
      expect(SHELL, `data contract: ${id}`).toContain(id);
    }
  });

  test("the shell DOM puts the chart after the strip and never uses positive tabindex", () => {
    const stripAt = SHELL.indexOf("<ReportDecisionStrip");
    const workspaceAt = SHELL.indexOf("<ReportWorkspace");
    expect(stripAt).toBeGreaterThan(-1);
    expect(workspaceAt).toBeGreaterThan(stripAt);
    expect(SHELL).not.toContain("<ReportFlowRow");
    expect(SHELL).not.toContain('data-testid="nifty-flow-above-chart"');
    expect(SHELL).not.toMatch(/tabindex\s*=\s*["']?[1-9]/);
    expect(WORKSPACE).not.toMatch(/tabindex\s*=\s*["']?[1-9]/);
  });

  test("one decision band lives in the strip, not in a second shell hero", () => {
    expect(SHELL).not.toContain("<ReportKpiHero");
    expect(SHELL).not.toContain('from "./ReportKpiHero"');
    expect(SHELL).toContain("REPORT_REPLAY_STRIP_HEIGHT");
  });

  test("the shell source carries no force-open verdict disclosure rule", () => {
    // A max-width `!important` rule reaching into the decision strip's
    // disclosure would win over its `data-open`/inline display state and
    // desync the MORE STATS toggle from what the reader sees.
    const disclosureRules = SHELL.split("\n").filter((line) =>
      /max-\[600px\][^\n]*disclosure/.test(line),
    );
    expect(disclosureRules).toEqual([]);
    for (const id of ["nifty-verdict-disclosure", "nifty-flow-windows-disclosure"]) {
      expect(SHELL, `force-open rule for ${id}`).not.toContain(`${id}']_[data-testid=`);
    }
  });

  test("all lazy boundaries and dock testids survive the rhythm pass", () => {
    const lazyChunks = [
      "ReportDecisionStrip",
      "ReportStrips",
      "ReportWorkspace",
      "ReportAnalytics",
      "ReportOverlays",
      "NiftyPressureDesk",
    ];
    for (const chunk of lazyChunks) expect(SHELL, chunk).toContain(`import("./${chunk}")`);
    for (const id of [
      "nifty-report-panel",
      "nifty-report-content",
      "nifty-chart-focus-exit",
      "nifty-main-row",
      "nifty-side-col",
      "nifty-side-tabs",
      "desk-insight-rail",
      "nifty-analytics-row",
      "nifty-iv-skew-row",
    ]) {
      expect(SHELL + WORKSPACE, id).toContain(id);
    }
  });
});

describe("Index Report A+B shell contract", () => {
  test("the report content is the single scroll owner", () => {
    expect(SHELL).toContain("overflow-y-auto");
    expect(SHELL).not.toContain('overflow: isDesk() ? "hidden"');
    // The page-level panel keeps its clipping frame; only its inner content
    // scrolls, so `app-main` never becomes a competing scroll container.
    expect(SHELL).toContain("overflow-hidden");
  });

  test("chart focus is an in-shell LEVEL 1 state, fullscreen stays LEVEL 2", () => {
    expect(SHELL).toContain('data-chart-focus=');
    expect(SHELL).toContain("nifty-chart-focus-exit");
    expect(SHELL).toContain('overlayOpen("chartFocus")');
    // LEVEL 2 is the pre-existing fullscreen PanelModal, still driven by the
    // chart's expand button (owned by the workspace lane).
    expect(OVERLAYS).toContain("ui.chartFull()");
    expect(OVERLAYS).toContain('variant="drawer"');
  });

  test("futures and ITM panels are dock tabs, not a row above the chart", () => {
    expect(SHELL).toContain('key: "futures"');
    expect(SHELL).toContain('key: "itm"');
    expect(SHELL).toContain("<NiftyFuturesPanel");
    expect(SHELL).toContain("<NiftyItmPeFlowPanel");
    expect(SHELL).not.toContain("function ReportFlowRow");
  });
});
