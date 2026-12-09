// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { replayBarLayout } from "./NiftyReplayBar";
import { flowWindowsLayout } from "./NiftyFlowWindows";
import { planHeadlineStyle, verdictWrapLayout } from "./ReportDecisionStrip";
import { VERDICT_BLOCK_HEIGHT } from "./ReportDecisionStrip";
import { DESK_DOCK_BAR_HEIGHT, dockLayout } from "./DeskDock";
import { intelStripLayout } from "./NiftyIntelStrip";

// Mobile-trimmed (Step 6): only the desktop (wide) layout contract survives.
describe("desktop layout is unchanged (1600 × 950)", () => {
  test("replay bar stays one 24px row", () => {
    expect(replayBarLayout(false)).toEqual({
      wrap: false,
      direction: "row",
      height: "24px",
      minHeight: "24px",
      overflowX: "hidden",
      whiteSpace: "nowrap",
      gapX: "16px",
      gapY: "0",
    });
  });

  test("flow windows stay one 24px row", () => {
    expect(flowWindowsLayout(false)).toEqual({
      wrap: false,
      direction: "row",
      height: "24px",
      minHeight: "24px",
      overflow: "hidden",
      whiteSpace: "nowrap",
    });
  });

  test("verdict wrap stays one block row and the headline keeps its ellipsis", () => {
    expect(verdictWrapLayout(false)).toEqual({
      wrap: false,
      direction: "row",
      height: `${VERDICT_BLOCK_HEIGHT}px`,
      minHeight: `${VERDICT_BLOCK_HEIGHT}px`,
      overflow: "hidden",
    });
    expect(planHeadlineStyle(false)["white-space"]).toBe("nowrap");
    expect(planHeadlineStyle(false).overflow).toBe("hidden");
  });

  test("desk dock stays one bar row with the shortcut hint", () => {
    expect(dockLayout(false)).toEqual({
      wrap: false,
      direction: "row",
      height: `${DESK_DOCK_BAR_HEIGHT}px`,
      minHeight: `${DESK_DOCK_BAR_HEIGHT}px`,
      overflowX: "auto",
      overflowY: "hidden",
      showHint: true,
    });
  });

  test("intel strip stays one 24px row", () => {
    expect(intelStripLayout(false)).toEqual({
      wrap: false,
      direction: "row",
      height: "24px",
      minHeight: "24px",
      overflowX: "auto",
      whiteSpace: "nowrap",
    });
  });
});
