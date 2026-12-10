import { createMemo, createSignal, For } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import type { OptionsAnalytics } from "@/api/optionsAnalytics";
import type { DockLeg } from "@/state/optionsDock";
import { expectedMove } from "@/utils/optionsMath";
import { formatNumber } from "@/utils/ui-helpers";
import {
  PayoffChartCore,
  formatPop,
  legGuides,
  type PayoffGuide,
  type PayoffSnapshot,
} from "../PayoffChartCore";
import { volPointsToIvDecimal } from "../charts/payoffMath";
import type { ProfitScenario } from "./probRead";
import { readProb } from "./probRead";
import type { AnalyticsMetricVM, AnalyticsTone } from "./types";

const finite = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value);

const TONE_VAR: Record<AnalyticsTone, string> = {
  positive: "var(--color-fin-positive)",
  negative: "var(--color-fin-negative)",
  warning: "var(--color-fin-warning)",
  info: "var(--color-fin-info)",
  neutral: "var(--color-fin-text-muted)",
};

const POP_HINT = "flat-vol POP / skew-adjusted POP — chance of finishing in profit under each model";
const MODEL_HINT = "flat vol = constant-IV lognormal · skew-adjusted = IV smile";
const SIGMA_HINT = "one standard deviation of the expiry distribution, in rupees";

const METRIC_HINTS: Record<string, string> = {
  "prob-metric-density": MODEL_HINT,
  "prob-metric-pop": POP_HINT,
  "prob-metric-sigma": SIGMA_HINT,
};

function modelLabel(model: string | null | undefined): string {
  if (!model) return "flat vol";
  const normalized = model.toLowerCase();
  if (normalized.includes("svi") || normalized.includes("skew") || normalized.includes("rnd")) {
    return "skew-adjusted";
  }
  return "flat vol";
}

function signedRupees(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}₹${Math.round(Math.abs(value)).toLocaleString("en-IN")}`;
}

/** The compact P&L ladder under the canvas: five rungs as five cells with
 *  the shock label over its amount. One run-on sentence wrapped mid-rung at
 *  390px (and read as a single line at 1600px), so each rung is now its own
 *  bordered column; a too-narrow amount truncates with its full text as title. */
function ScenarioRow(props: { scenarios: ProfitScenario[] }) {
  return (
    <Box
      className="grid grid-cols-5 shrink-0 border-t border-fin-border"
      data-testid="prob-scenarios"
    >
      <For each={props.scenarios}>
        {(scenario, index) => (
          <Box
            className={`flex min-w-0 flex-col px-1 py-1${
              index() > 0 ? " border-l border-fin-border" : ""
            }`}
            data-testid={`prob-scenario-${index()}`}
            title={`${scenario.label} ${signedRupees(scenario.pnl)}`}
          >
            <Text
              size="xs"
              c="dimmed"
              className="truncate"
              style={{ "font-size": `${typeSize("micro")}px` }}
            >
              {scenario.label}
            </Text>
            <Text
              size="xs"
              fw={700}
              className="truncate font-mono tabular-nums"
              style={{
                "font-size": `${typeSize("micro")}px`,
                color:
                  scenario.pnl >= 0
                    ? "var(--color-fin-positive)"
                    : "var(--color-fin-negative)",
              }}
            >
              {signedRupees(scenario.pnl)}
            </Text>
          </Box>
        )}
      </For>
    </Box>
  );
}

/** Local footer cell: same shape as the shared metric, plus a native tooltip. */
function ProbMetric(props: {
  label: string;
  value: string;
  testId: string;
  tone?: AnalyticsTone;
  bordered?: boolean;
  hint?: string;
}) {
  return (
    <Box
      className={`flex min-w-0 flex-1 flex-col justify-center px-1.5${
        props.bordered ? " border-l border-fin-border" : ""
      }`}
      data-testid={props.testId}
      title={props.hint}
    >
      <Text
        size="xs"
        c="dimmed"
        className="truncate uppercase"
        style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.06em", "line-height": "1.1" }}
      >
        {props.label}
        {props.hint ? " ⓘ" : ""}
      </Text>
      <Text
        size="xs"
        fw={700}
        className="truncate font-mono tabular-nums"
        title={props.value}
        style={{
          "font-size": `${typeSize("micro")}px`,
          "line-height": "1.2",
          ...(props.tone ? { color: TONE_VAR[props.tone] } : {}),
        }}
        data-testid={`${props.testId}-value`}
      >
        {props.value}
      </Text>
    </Box>
  );
}

function ProbFooter(props: { metrics: AnalyticsMetricVM[]; testId?: string }) {
  return (
    <Box
      className="flex shrink-0 flex-wrap items-stretch border-t border-fin-border pb-1.5 sm:min-h-[24px] sm:flex-nowrap"
      data-testid={props.testId ?? "prob-footer"}
    >
      <For each={props.metrics}>
        {(metric, index) => (
          <Box
            className={`flex w-1/2 min-w-0 sm:w-auto sm:flex-1${
              index() >= 2 ? " border-t border-fin-border sm:border-t-0" : ""
            }`}
          >
            <ProbMetric
              label={metric.label}
              value={metric.value}
              testId={metric.testId ?? `prob-metric-${index() + 1}`}
              tone={metric.tone}
              bordered={index() > 0}
              hint={METRIC_HINTS[metric.testId ?? ""]}
            />
          </Box>
        )}
      </For>
    </Box>
  );
}

/** Probability view of the same position: flat-vol payoff plus the skew read. */
export function ProbPanel(props: {
  legs: DockLeg[];
  spot: number;
  /** ATM IV in vol points (13.8 = 13.8 %). */
  iv: number | null;
  dteYears: number;
  /**
   * Selected expiry date. When set, POP/σ/E[P&L] read that expiry's backend
   * probability block — never the top-level mirror. Hosts without a
   * selection (workspace what-if) keep the legacy top-level read.
   */
  expiry?: string | null;
  data: OptionsAnalytics | null;
}) {
  const [snapshot, setSnapshot] = createSignal<PayoffSnapshot | null>(null);
  const ivDecimal = () => volPointsToIvDecimal(props.iv);
  const hasLegs = () => props.legs.length > 0;

  const prob = createMemo(() => readProb(props.legs, props.spot));

  const probability = createMemo(() => {
    const data = props.data;
    if (!data) return null;
    if (props.expiry != null) {
      return data.expiries.find((entry) => entry.date === props.expiry)?.probability ?? null;
    }
    return data.probability ?? null;
  });

  const sigma = createMemo(() => {
    // Backend-wins: the selected expiry's probability.sigma (the ported
    // logModel in api/options_analytics), else the local flat-vol σ.
    const block = probability();
    if (finite(block?.sigma)) return block!.sigma!;
    return Number.isFinite(ivDecimal())
      ? expectedMove(props.spot, ivDecimal(), props.dteYears)
      : null;
  });

  const sigmaBand = createMemo((): [number, number] | null => {
    const value = sigma();
    return finite(value) ? [props.spot - value!, props.spot + value!] : null;
  });

  const guides = createMemo((): PayoffGuide[] => {
    const out: PayoffGuide[] = legGuides(props.legs);
    const pain = props.data?.levels.maxPain;
    if (finite(pain)) {
      out.push({ x: pain!, color: palette.PRIMARY, dash: "dashed", label: "MP" });
    }
    return out;
  });

  const metrics = (): AnalyticsMetricVM[] => {
    const snap = snapshot();
    const block = probability();
    // Backend-wins: finite per-expiry flatPop/skewPop/expectedPnl override
    // the local snapshot. The snapshot is the fallback only when the backend
    // block is absent or null (leg-free payloads) — same algorithm the
    // backend port is parity-tested against, labelled by the flat-vol hint.
    const flatPop = finite(block?.flatPop)
      ? formatPop(block!.flatPop!)
      : snap
        ? formatPop(snap.pop)
        : "—";
    const skewAvailable = finite(block?.skewPop);
    const popValue = skewAvailable
      ? `${flatPop} / ${formatPop(block!.skewPop!)}`
      : `${flatPop} · Skew POP unavailable`;
    const pnl = finite(block?.expectedPnl)
      ? block!.expectedPnl!
      : (snap?.expectedPnl ?? null);
    const pnlText = finite(pnl)
      ? `${pnl! > 0 ? "+" : pnl! < 0 ? "−" : ""}₹${formatNumber(Math.abs(pnl!))}`
      : "—";
    const move = sigma();
    const moveText = finite(move) ? `₹${formatNumber(move!)}` : "—";
    return [
      {
        label: "MODEL",
        value: modelLabel(block?.model),
        testId: "prob-metric-density",
      },
      {
        label: skewAvailable ? "POP · FLAT / SKEW" : "POP",
        value: popValue,
        testId: "prob-metric-pop",
      },
      {
        label: "EXPECTED P&L",
        value: pnlText,
        testId: "prob-metric-pnl",
        tone: finite(pnl) ? (pnl! > 0 ? "positive" : "negative") : undefined,
      },
      {
        label: "1σ MOVE",
        value: moveText,
        testId: "prob-metric-sigma",
      },
    ];
  };

  return (
    <Box className="flex min-h-0 flex-1 flex-col" data-testid="analytics-prob">
      {hasLegs() ? (
        <>
          <PayoffChartCore
            legs={props.legs}
            spot={props.spot}
            iv={ivDecimal()}
            dteYears={props.dteYears}
            guides={guides()}
            footer={false}
            data-testid="prob-chart"
            onSnapshot={setSnapshot}
            shadeProfitLoss={true}
            breakevens={prob().breakevens}
            sigmaBand={sigmaBand()}
          />
          <ScenarioRow scenarios={prob().scenarios} />
          <ProbFooter metrics={metrics()} testId="prob-footer" />
        </>
      ) : (
        <Box
          className="flex min-h-0 flex-1 items-center justify-center"
          data-testid="prob-empty"
        >
          <Text size="xs" c="dimmed">
            Add a leg to see probability
          </Text>
        </Box>
      )}
    </Box>
  );
}
