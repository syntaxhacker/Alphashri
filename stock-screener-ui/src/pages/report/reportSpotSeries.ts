/**
 * One spot definition per frame.
 *
 * The decision strip, chain read and walls all print the report payload's
 * `spot`, while the 15m sparkline used to print the last `spot` of the
 * chain10s series without checking that the two belong together. A stale
 * chain (another session) or another instrument's series then read as a
 * ~3,570-point "move" inside a frame whose every other number said 22,363.
 *
 * A 15m sparkline is only honest when its points are from the frame's own
 * session and stay in the neighbourhood of the frame spot. Otherwise the
 * series is reported empty with a reason the cell can name, never a value.
 */
import { istSessionDate, parseIstTimestampMs } from "./niftyDataFreshness";
import type { OiPoint } from "./niftyFlowRead";

/**
 * A 15-minute index move beyond 2% is not a move, it is a different series
 * (another underlying, or a stale session with a shifted level). NIFTY's
 * biggest 15m swings are a few tenths of a percent; even a violent open stays
 * far below this. RELIANCE and SENSEX get the same relative allowance.
 */
export const SPOT_SERIES_MAX_DRIFT_PCT = 2;

export type SpotSeriesReason = "no-points" | "other-session" | "spot-mismatch" | "too-few";

export interface SpotSeriesRead {
  /** Points that survived the session and drift checks, oldest first. */
  points: OiPoint[];
  /**
   * Spot values for the line, offset so the last one equals the frame spot when
   * the frame has one. The shape (and delta) is the chain's; the level is the
   * frame's single definition, so the sparkline can never print a second spot.
   */
  values: number[];
  last: number | null;
  delta: number | null;
  /** Non-null exactly when no line can be drawn; the UI names this, never `—`. */
  reason: SpotSeriesReason | null;
}

export interface SpotSeriesOptions {
  /** The frame's single spot (the report payload), when it has one. */
  frameSpot?: number | null;
  /** The frame's session date (`YYYY-MM-DD`), when it has one. */
  sessionDate?: string | null;
}

const finitePositive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const emptyRead = (reason: SpotSeriesReason): SpotSeriesRead => ({
  points: [],
  values: [],
  last: null,
  delta: null,
  reason,
});

/** IST session of a point's stamp, or null when the stamp cannot be dated. */
export function pointSessionDate(
  t: string,
  fallbackSession?: string | null,
): string | null {
  const ms = parseIstTimestampMs(t, fallbackSession ?? undefined);
  return ms === null ? null : istSessionDate(ms);
}

/**
 * Keep only points stamped in `sessionDate`. With a session pinned, a point
 * whose stamp cannot be parsed is dropped (it cannot be proven to belong);
 * without one, every point is kept.
 */
export function filterPointsToSession(
  points: readonly OiPoint[] | null | undefined,
  sessionDate?: string | null,
): OiPoint[] {
  const list = (points ?? []).filter((p) => p && typeof p.t === "string");
  if (!sessionDate) return list;
  return list.filter((p) => pointSessionDate(p.t, sessionDate) === sessionDate);
}

/** A spot series that may be drawn for this frame, or an explicit reason. */
export function reconcileSpotSeries(
  points: readonly OiPoint[] | null | undefined,
  opts: SpotSeriesOptions = {},
): SpotSeriesRead {
  const stamped = (points ?? []).filter(
    (p) => p && typeof p.t === "string" && finitePositive(p.spot),
  );
  if (stamped.length === 0) return emptyRead("no-points");
  const valid = filterPointsToSession(stamped, opts.sessionDate);
  if (valid.length === 0) return emptyRead("other-session");

  let series = valid;
  const frameSpot = opts.frameSpot;
  if (finitePositive(frameSpot)) {
    const within = (value: number) =>
      (Math.abs(value - frameSpot) / frameSpot) * 100 <= SPOT_SERIES_MAX_DRIFT_PCT;
    // Judge the whole series by its latest point: a series that starts near
    // the frame and walks away is as foreign as one that never matched, and
    // dropping only the far tail would draw a half-true line.
    if (!within(series[series.length - 1].spot as number)) {
      return emptyRead("spot-mismatch");
    }
    series = series.filter((p) => within(p.spot as number));
  }
  if (series.length < 2) {
    const only = series[0]?.spot ?? null;
    return {
      ...emptyRead("too-few"),
      values: only === null ? [] : [only],
      last: only,
    };
  }
  const raw = series.map((p) => p.spot as number);
  const anchor = finitePositive(frameSpot) ? frameSpot : raw[raw.length - 1];
  const offset = anchor - raw[raw.length - 1];
  const values = raw.map((value) => value + offset);
  return {
    points: series,
    values,
    last: values[values.length - 1],
    delta: values[values.length - 1] - values[0],
    reason: null,
  };
}

/** Short, neutral sentence for a cell with no series. */
export function spotSeriesReasonText(reason: SpotSeriesReason | null): string {
  switch (reason) {
    case "other-session":
      return "No spot series for this session";
    case "spot-mismatch":
      return "Chain spot does not match this frame";
    case "too-few":
      return "Not enough spot points yet";
    case "no-points":
    default:
      return "No spot series yet";
  }
}
