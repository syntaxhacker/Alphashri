import { describe, expect, test } from "vitest";

import type { OiPoint } from "./niftyFlowRead";
import {
  filterPointsToSession,
  pointSessionDate,
  reconcileSpotSeries,
  SPOT_SERIES_MAX_DRIFT_PCT,
  spotSeriesReasonText,
} from "./reportSpotSeries";

const point = (t: string, spot: number): OiPoint => ({ t, spot, ce: 1, pe: 1 });

const SESSION = "2026-10-12";
const matching = [
  point(`${SESSION}T09:16:00+05:30`, 22_350),
  point(`${SESSION}T09:20:00+05:30`, 22_361),
  point(`${SESSION}T09:31:00+05:30`, 22_363.35),
];

describe("reconcileSpotSeries", () => {
  test("keeps a series from the frame session and near the frame spot", () => {
    const read = reconcileSpotSeries(matching, { frameSpot: 22_363.35, sessionDate: SESSION });
    expect(read.reason).toBeNull();
    expect(read.points).toHaveLength(3);
    expect(read.last).toBe(22_363.35);
    expect(read.delta).toBeCloseTo(13.35, 2);
  });

  test("rejects a series from another session even when its level looks plausible", () => {
    const read = reconcileSpotSeries(
      [
        point("2026-12-08T09:16:00+05:30", 25_930),
        point("2026-12-08T09:31:00+05:30", 25_933.9),
      ],
      { frameSpot: 22_363.35, sessionDate: SESSION },
    );
    expect(read).toEqual({
      points: [],
      values: [],
      last: null,
      delta: null,
      reason: "other-session",
    });
    expect(spotSeriesReasonText(read.reason)).toBe("No spot series for this session");
  });

  test("rejects a same-session series whose level belongs to another instrument", () => {
    const read = reconcileSpotSeries(
      [
        point(`${SESSION}T09:16:00+05:30`, 25_940),
        point(`${SESSION}T09:31:00+05:30`, 25_933.9),
      ],
      { frameSpot: 22_363.35, sessionDate: SESSION },
    );
    expect(read.points).toEqual([]);
    expect(read.reason).toBe("spot-mismatch");
    expect(read.last).toBeNull();
  });

  test("judges the series by its latest point, not by a lucky early match", () => {
    const read = reconcileSpotSeries(
      [
        point(`${SESSION}T09:16:00+05:30`, 22_363),
        point(`${SESSION}T09:31:00+05:30`, 22_363 * 1.05),
      ],
      { frameSpot: 22_363, sessionDate: SESSION },
    );
    expect(read.reason).toBe("spot-mismatch");
  });

  test("tolerates a real 15m move inside the drift allowance", () => {
    const spot = 22_363;
    const moved = spot * (1 + (SPOT_SERIES_MAX_DRIFT_PCT - 0.5) / 100);
    const read = reconcileSpotSeries(
      [point(`${SESSION}T09:16:00+05:30`, spot), point(`${SESSION}T09:31:00+05:30`, moved)],
      { frameSpot: spot, sessionDate: SESSION },
    );
    expect(read.reason).toBeNull();
    expect(read.points).toHaveLength(2);
  });

  test("anchors the level to the frame spot while keeping the chain's 15m delta", () => {
    // Chain last is 22,361 (2 pts under the frame's 22,363.35): the line shape
    // and delta stay the chain's, but the printed level is the frame's one spot.
    const read = reconcileSpotSeries(
      [
        point(`${SESSION}T09:16:00+05:30`, 22_349),
        point(`${SESSION}T09:31:00+05:30`, 22_361),
      ],
      { frameSpot: 22_363.35, sessionDate: SESSION },
    );
    expect(read.values[0]).toBeCloseTo(22_351.35, 6);
    expect(read.values[1]).toBeCloseTo(22_363.35, 6);
    expect(read.last).toBeCloseTo(22_363.35, 6);
    expect(read.delta).toBeCloseTo(12, 6);
  });

  test("a single point is not a line", () => {
    const read = reconcileSpotSeries([point(`${SESSION}T09:16:00+05:30`, 22_363)], {
      frameSpot: 22_363,
      sessionDate: SESSION,
    });
    expect(read.reason).toBe("too-few");
    expect(read.last).toBe(22_363);
    expect(read.delta).toBeNull();
  });

  test("no usable spot point reports no-points, not a fake zero", () => {
    expect(reconcileSpotSeries([], {}).reason).toBe("no-points");
    expect(
      reconcileSpotSeries([{ t: `${SESSION}T09:16:00+05:30`, ce: 1, pe: 1, spot: null }], {}).reason,
    ).toBe("no-points");
    expect(reconcileSpotSeries([point("bad", 22_363)], {}).reason).toBe("too-few");
  });

  test("an absent frame spot still draws the series (no invented mismatch)", () => {
    const read = reconcileSpotSeries(matching, { sessionDate: SESSION });
    expect(read.reason).toBeNull();
    expect(read.last).toBe(22_363.35);
  });
});

describe("session helpers", () => {
  test("bare tape clocks are dated by the frame session", () => {
    expect(pointSessionDate("09:31", SESSION)).toBe(SESSION);
    expect(pointSessionDate("09:31", "2026-12-08")).toBe("2026-12-08");
    expect(pointSessionDate("not-a-clock")).toBeNull();
  });

  test("filterPointsToSession keeps undated points and drops other sessions", () => {
    const kept = filterPointsToSession(
      [
        point("09:31", 22_363),
        point("2026-12-08T09:31:00+05:30", 25_933),
        point(`${SESSION}T09:31:00+05:30`, 22_363),
      ],
      SESSION,
    );
    expect(kept.map((p) => p.spot)).toEqual([22_363, 22_363]);
  });
});
