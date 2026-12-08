import { Show, createMemo } from "solid-js";
import { Box, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { useNiftyReport } from "./ReportContext";
import { fmtFlowOi } from "./niftyFlowRead";
import type { OiPoint } from "./niftyFlowRead";
import { formatReportFixed, formatReportNum } from "./reportFormat";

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

/**
 * Live movement strip below the decision band: spot and net-OI sparklines over
 * the last 15 minutes of chain10s points, plus the futures basis level
 * (front-month close − spot). Layout only — no verdict text; direction reads
 * from the signed numbers, colour only reinforces the sign of each change.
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

  const windowPoints = createMemo<OiPoint[]>(() => {
    const raw = store.data?.oiPoints?.() ?? [];
    const stamped = (raw ?? [])
      .filter((p) => p && typeof p.t === "string" && Number.isFinite(Date.parse(p.t)))
      .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    if (stamped.length === 0) return [];
    const lastMs = Date.parse(stamped[stamped.length - 1].t);
    return stamped.filter((p) => Date.parse(p.t) >= lastMs - WINDOW_MS);
  });

  const spotSpark = createMemo(() => {
    const values = windowPoints()
      .map((p) => p.spot)
      .filter(
        (v): v is number =>
          typeof v === "number" && Number.isFinite(v) && v > 0,
      );
    if (values.length < 2) return null;
    return {
      polyline: sparkPoints(values),
      last: values[values.length - 1],
      delta: values[values.length - 1] - values[0],
    };
  });

  const flowSpark = createMemo(() => {
    const nets = windowPoints()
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
    const report = store.data?.report?.();
    const series = report?.futures?.series ?? [];
    let futClose: number | null = null;
    for (let i = series.length - 1; i >= 0; i--) {
      const close = series[i]?.close;
      if (typeof close === "number" && Number.isFinite(close) && close > 0) {
        futClose = close;
        break;
      }
    }
    if (futClose === null) return null;
    let spot: number | null = null;
    const reportSpot = report?.spot;
    if (
      typeof reportSpot === "number" &&
      Number.isFinite(reportSpot) &&
      reportSpot > 0
    ) {
      spot = reportSpot;
    } else {
      const points = store.data?.oiPoints?.() ?? [];
      for (let i = points.length - 1; i >= 0; i--) {
        const s = points[i]?.spot;
        if (typeof s === "number" && Number.isFinite(s) && s > 0) {
          spot = s;
          break;
        }
      }
    }
    if (spot === null) return null;
    return futClose - spot;
  });

  const hairline = `1px solid ${palette.alpha(palette.BORDER, 0.6)}`;

  return (
    <Show when={mode() === "live"}>
      <Box
        data-testid="moving-now-strip"
        className="flex items-stretch w-full min-w-0 shrink-0 overflow-hidden"
        style={{ "border-top": hairline, "border-bottom": hairline }}
      >
        <Box
          data-testid="moving-now-spot"
          className="flex flex-col gap-1 flex-1 min-w-0 px-2 py-1"
        >
          <Text
            size="xs"
            fw={700}
            c="dimmed"
            span
            className="tracking-[0.08em] whitespace-nowrap"
          >
            SPOT 15m
          </Text>
          <Show
            when={spotSpark()}
            fallback={
              <Text size="xs" c="dimmed" span className="whitespace-nowrap">
                —
              </Text>
            }
          >
            {(spark) => (
              <Box className="flex items-center gap-2 min-w-0">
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
                  className="shrink-0 whitespace-nowrap tabular-nums"
                >
                  {formatReportNum(spark().last, { digits: 1 })}
                </Text>
                <Text
                  data-testid="moving-now-spot-delta"
                  size="xs"
                  fw={700}
                  span
                  className="shrink-0 whitespace-nowrap tabular-nums"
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

        <Box
          data-testid="moving-now-flow"
          className="flex flex-col gap-1 flex-1 min-w-0 px-2 py-1"
          style={{ "border-left": hairline }}
        >
          <Text
            size="xs"
            fw={700}
            c="dimmed"
            span
            className="tracking-[0.08em] whitespace-nowrap"
          >
            NET OI 15m
          </Text>
          <Show
            when={flowSpark()}
            fallback={
              <Text size="xs" c="dimmed" span className="whitespace-nowrap">
                —
              </Text>
            }
          >
            {(spark) => (
              <Box className="flex items-center gap-2 min-w-0">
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
                  className="shrink-0 whitespace-nowrap tabular-nums"
                >
                  {fmtFlowOi(spark().last)}
                </Text>
              </Box>
            )}
          </Show>
        </Box>

        <Box
          data-testid="moving-now-basis"
          className="flex flex-col gap-1 flex-1 min-w-0 px-2 py-1"
          style={{ "border-left": hairline }}
        >
          <Text
            size="xs"
            fw={700}
            c="dimmed"
            span
            className="tracking-[0.08em] whitespace-nowrap"
          >
            BASIS
          </Text>
          <Show
            when={basis()}
            fallback={
              <Text size="xs" c="dimmed" span className="whitespace-nowrap">
                —
              </Text>
            }
          >
            {(value) => (
              <Text
                data-testid="moving-now-basis-value"
                size="sm"
                fw={700}
                span
                className="whitespace-nowrap tabular-nums"
                style={{
                  color: value() >= 0 ? palette.POSITIVE : palette.NEGATIVE,
                }}
              >
                {signedPts(value())}
              </Text>
            )}
          </Show>
        </Box>
      </Box>
    </Show>
  );
}
