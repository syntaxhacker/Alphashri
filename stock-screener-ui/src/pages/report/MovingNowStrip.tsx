import { Show, createMemo } from "solid-js";
import type { JSX } from "solid-js";
import { Box, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { useNiftyReport } from "./ReportContext";
import { parseIstTimestampMs } from "./niftyDataFreshness";
import { fmtFlowOi } from "./niftyFlowRead";
import type { OiPoint } from "./niftyFlowRead";
import { formatReportFixed, formatReportNum } from "./reportFormat";
import {
  filterPointsToSession,
  reconcileSpotSeries,
  spotSeriesReasonText,
} from "./reportSpotSeries";

const WINDOW_MS = 15 * 60_000;
const SPARK_W = 90;
const SPARK_H = 28;

function sparkPoints(values: number[]): string {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((value, i) => {
      const x = (i / (values.length - 1)) * SPARK_W;
      const y = SPARK_H - ((value - min) / span) * (SPARK_H - 2) - 1;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

function signedPts(value: number): string {
  return formatReportFixed(value, { digits: 1, sign: "always", minus: "−" });
}

// Three cells share the strip at 600+, but a phone stacks them as three
// one-line rows: side by side the 90px sparkline (plus value and delta) had no
// room at 390 and clipped its own readout.
const STRIP_CLASS =
  "flex flex-col min-[600px]:flex-row items-stretch w-full min-w-0 shrink-0 overflow-hidden";
const CELL_CLASS =
  "flex flex-col gap-1 flex-1 min-w-0 px-2 py-1 max-[600px]:flex-row max-[600px]:items-center max-[600px]:gap-2";
// One hairline between cells: a left rule on a row, a top rule when stacked.
const CELL_DIVIDE_CLASS =
  "max-[600px]:border-t max-[600px]:border-t-[color:var(--strip-hairline)] min-[600px]:border-l min-[600px]:border-l-[color:var(--strip-hairline)]";
const LABEL_CLASS = "tracking-[0.08em] whitespace-nowrap";
const READOUT_CLASS = "flex items-center gap-2 min-w-0 flex-1";

/**
 * Live movement strip below the decision band: spot and net-OI sparklines over
 * the last 15 minutes of chain10s points, plus the futures basis level
 * (front-month close − spot). Layout only — no verdict text; direction reads
 * from the signed numbers, colour only reinforces the sign of each change.
 *
 * The spot cell obeys one spot definition per frame: its series must belong to
 * the frame's session and sit near the report's spot, otherwise it names that
 * mismatch instead of printing a foreign level. A cell with no series states
 * why; the strip itself is absent when all three are empty.
 */
export function MovingNowStrip() {
  const store = useNiftyReport();

  const mode = () => {
    try {
      return store.selection?.mode?.() ?? "live";
    } catch {
      return "live";
    }
  };

  const report = () => store.data?.report?.() ?? null;
  const frameSpot = () => {
    const spot = report()?.spot;
    return typeof spot === "number" && Number.isFinite(spot) && spot > 0 ? spot : null;
  };
  const frameSession = () => {
    const current = report();
    return current?.date || current?.market?.session_date || null;
  };

  const windowPoints = createMemo<OiPoint[]>(() => {
    const session = frameSession();
    const stampMs = (p: OiPoint) => parseIstTimestampMs(p.t, session) ?? Number.NaN;
    const raw = store.data?.oiPoints?.() ?? [];
    const stamped = (raw ?? [])
      .filter((p) => p && typeof p.t === "string" && Number.isFinite(stampMs(p)))
      .sort((a, b) => stampMs(a) - stampMs(b));
    if (stamped.length === 0) return [];
    const lastMs = stampMs(stamped[stamped.length - 1]);
    return stamped.filter((p) => stampMs(p) >= lastMs - WINDOW_MS);
  });

  const spotRead = createMemo(() =>
    reconcileSpotSeries(windowPoints(), {
      frameSpot: frameSpot(),
      sessionDate: frameSession(),
    }),
  );

  const spotSpark = createMemo(() => {
    const read = spotRead();
    if (read.last === null || read.delta === null || read.points.length < 2) return null;
    return {
      polyline: sparkPoints(read.values),
      last: read.last,
      delta: read.delta,
    };
  });

  const flowSpark = createMemo(() => {
    const nets = filterPointsToSession(windowPoints(), frameSession())
      .filter(
        (p) =>
          typeof p.ce === "number" &&
          Number.isFinite(p.ce) &&
          typeof p.pe === "number" &&
          Number.isFinite(p.pe),
      )
      .map((p) => p.pe - p.ce);
    if (nets.length < 2) return null;
    return {
      polyline: sparkPoints(nets),
      last: nets[nets.length - 1],
      delta: nets[nets.length - 1] - nets[0],
    };
  });

  /** Futures basis level: last front-month close minus spot. The futures
   *  block carries no basis field of its own, so this is the level difference
   *  only — no change is implied. */
  const basis = createMemo<number | null>(() => {
    const current = report();
    const series = current?.futures?.series ?? [];
    let futClose: number | null = null;
    for (let i = series.length - 1; i >= 0; i--) {
      const close = series[i]?.close;
      if (typeof close === "number" && Number.isFinite(close) && close > 0) {
        futClose = close;
        break;
      }
    }
    if (futClose === null) return null;
    const reportSpot = frameSpot();
    if (reportSpot !== null) return futClose - reportSpot;
    const points = store.data?.oiPoints?.() ?? [];
    for (let i = points.length - 1; i >= 0; i--) {
      const s = points[i]?.spot;
      if (typeof s === "number" && Number.isFinite(s) && s > 0) return futClose - s;
    }
    return null;
  });

  const hasAny = () => spotSpark() !== null || flowSpark() !== null || basis() !== null;

  const hairline = `1px solid ${palette.alpha(palette.BORDER, 0.6)}`;

  return (
    <Show when={mode() === "live" && hasAny()}>
      <Box
        data-testid="moving-now-strip"
        className={STRIP_CLASS}
        style={{
          "--strip-hairline": palette.alpha(palette.BORDER, 0.6),
          "border-top": hairline,
          "border-bottom": hairline,
        }}
      >
        <Box data-testid="moving-now-spot" className={CELL_CLASS}>
          <Text size="xs" fw={700} c="dimmed" span className={LABEL_CLASS}>
            SPOT 15m
          </Text>
          <Show
            when={spotSpark()}
            fallback={<EmptyRead testId="moving-now-spot-empty" text={spotSeriesReasonText(spotRead().reason)} />}
          >
            {(spark) => (
              <Box className={READOUT_CLASS}>
                <svg
                  data-testid="moving-now-spot-spark"
                  class="flex-1 min-w-0"
                  width={SPARK_W}
                  height={SPARK_H}
                  viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Spot ${formatReportNum(spark().last)} ${signedPts(spark().delta)} over 15 minutes`}
                >
                  <polyline
                    points={spark().polyline}
                    fill="none"
                    stroke={spark().delta >= 0 ? palette.POSITIVE : palette.NEGATIVE}
                    stroke-width="1.5"
                    vector-effect="non-scaling-stroke"
                  />
                </svg>
                <Text
                  data-testid="moving-now-spot-value"
                  size="sm"
                  fw={700}
                  span
                  className="shrink-0 whitespace-nowrap font-mono tabular-nums"
                >
                  {formatReportNum(spark().last, { digits: 1 })}
                </Text>
                <Text
                  data-testid="moving-now-spot-delta"
                  size="xs"
                  fw={700}
                  span
                  className="shrink-0 whitespace-nowrap font-mono tabular-nums"
                  style={{
                    color: spark().delta >= 0 ? palette.POSITIVE : palette.NEGATIVE,
                  }}
                >
                  {signedPts(spark().delta)}
                </Text>
              </Box>
            )}
          </Show>
        </Box>

        <Box data-testid="moving-now-flow" className={`${CELL_CLASS} ${CELL_DIVIDE_CLASS}`}>
          <Text size="xs" fw={700} c="dimmed" span className={LABEL_CLASS}>
            NET OI 15m
          </Text>
          <Show
            when={flowSpark()}
            fallback={<EmptyRead testId="moving-now-flow-empty" text="No 15m OI series" />}
          >
            {(spark) => (
              <Box className={READOUT_CLASS}>
                <svg
                  data-testid="moving-now-flow-spark"
                  class="flex-1 min-w-0"
                  width={SPARK_W}
                  height={SPARK_H}
                  viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Net OI ${fmtFlowOi(spark().last)}`}
                >
                  <polyline
                    points={spark().polyline}
                    fill="none"
                    stroke={spark().delta >= 0 ? palette.POSITIVE : palette.NEGATIVE}
                    stroke-width="1.5"
                    vector-effect="non-scaling-stroke"
                  />
                </svg>
                <Text
                  data-testid="moving-now-flow-value"
                  size="sm"
                  fw={700}
                  span
                  className="shrink-0 whitespace-nowrap font-mono tabular-nums"
                >
                  {fmtFlowOi(spark().last)}
                </Text>
              </Box>
            )}
          </Show>
        </Box>

        <Box data-testid="moving-now-basis" className={`${CELL_CLASS} ${CELL_DIVIDE_CLASS}`}>
          <Text size="xs" fw={700} c="dimmed" span className={LABEL_CLASS}>
            BASIS
          </Text>
          <Show
            when={basis() !== null}
            fallback={<EmptyRead testId="moving-now-basis-empty" text="No futures series" />}
          >
            <Text
              data-testid="moving-now-basis-value"
              size="sm"
              fw={700}
              span
              className="whitespace-nowrap font-mono tabular-nums"
              style={{
                color: (basis() ?? 0) >= 0 ? palette.POSITIVE : palette.NEGATIVE,
              }}
            >
              {signedPts(basis() ?? 0)}
            </Text>
          </Show>
        </Box>
      </Box>
    </Show>
  );
}

/** A named empty state: a cell with no series says why, never a bare dash. */
function EmptyRead(props: { testId: string; text: string }): JSX.Element {
  return (
    <Text
      data-testid={props.testId}
      size="xs"
      c="dimmed"
      span
      className="min-w-0 truncate whitespace-nowrap"
      title={props.text}
    >
      {props.text}
    </Text>
  );
}
