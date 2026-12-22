import { Badge, Box, Stack, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { IconActivity, IconChartBar } from "@/ui/icons";
import { createEffect, createMemo, onCleanup, onMount, For } from "solid-js";
import type * as ECharts from "echarts";
import { OptionAlerts } from "./OptionAlerts";
import { IVSkewChart } from "./IVSkewChart";
import { fontWeights } from "../../../config/theme";
import { HIGH_TURNOVER_VOL_OI_RATIO, pcrTone } from "@/config/optionsMath";
import { CompactPanel } from "../../common/compact";
import { loadEcharts } from "@/utils/loadEcharts";

interface OIAnalysisProps {
  strikeMatrix: Array<{ strike: number; ce: any; pe: any }>;
  spotPrice: number | null;
  summary?: { pcr?: number | null } | null;
}

const finiteOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * Backend oi_change/oi_change_pct are preferred when the leg carries them
 * (null = prev_oi was not served, so the change is unknown — no fallback).
 * The oi-prevOi subtraction is a legacy-payload fallback only (field absent);
 * it is just two backend fields, and the backend value wins when present.
 */
function resolveOiChange(contract: any): { change: number | null; changePct: number | null } {
  const md = contract?.market_data;
  const rawChange = contract?.oi_change !== undefined ? contract.oi_change : md?.oi_change;
  const rawPct = contract?.oi_change_pct !== undefined ? contract.oi_change_pct : md?.oi_change_pct;
  if (rawChange !== undefined || rawPct !== undefined) {
    return { change: finiteOrNull(rawChange), changePct: finiteOrNull(rawPct) };
  }
  const oi = md?.oi ?? 0;
  const prevOi = md?.prev_oi ?? 0;
  const change = oi - prevOi;
  return { change, changePct: prevOi > 0 ? (change / prevOi) * 100 : null };
}

export function OIAnalysis(props: OIAnalysisProps) {
  let chartEl: HTMLDivElement | undefined;
  let chart: ECharts.ECharts | undefined;
  let disposed = false;

  const analysisData = createMemo(() => {
    const allOptions = props.strikeMatrix
      .flatMap(({ strike, ce, pe }) => [
        { strike, type: "CE", contract: ce },
        { strike, type: "PE", contract: pe },
      ])
      .filter((opt) => opt.contract);

    const spikes = allOptions
      .map((opt) => {
        const oi = opt.contract.market_data?.oi ?? 0;
        const volume = opt.contract.market_data?.volume ?? 0;
        const { change, changePct } = resolveOiChange(opt.contract);
        const volOiRatio = change ? volume / Math.abs(change) : volume;
        const activityType = volOiRatio > HIGH_TURNOVER_VOL_OI_RATIO ? "High churn" : "OI build";
        return { ...opt, change, changePct, oi, activityType };
      })
      .filter((opt) => opt.change != null && opt.change > 0)
      .sort((a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity))
      .slice(0, 6);

    const chartData = props.strikeMatrix
      .map(({ strike, ce, pe }) => ({
        strike,
        // Unknown (null) change plots as no bar, never a fabricated zero delta.
        ceChange: resolveOiChange(ce).change ?? 0,
        peChange: resolveOiChange(pe).change ?? 0,
      }))
      .filter((d) => Math.abs(d.ceChange) > 100 || Math.abs(d.peChange) > 100);

    return { spikes, chartData };
  });

  // PCR is put OI ÷ call OI and comes from the summary. The old "PCR trend"
  // compared the largest PE and CE OI changes on the spike chart, which is a
  // different quantity — share the table tab's tone helper instead.
  const pcr = createMemo(() => {
    const raw = props.summary?.pcr;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  });
  const pcrLabel = createMemo(() => {
    const tone = pcrTone(pcr());
    return tone === "bullish" ? "Bullish bias" : tone === "bearish" ? "Bearish bias" : "Neutral";
  });
  const pcrDisplay = createMemo(() => (pcr() == null ? "unavailable" : (pcr() as number).toFixed(2)));
  const pcrText = createMemo(() =>
    pcr() == null
      ? "PCR (put/call OI) unavailable"
      : `PCR (put/call OI) ${pcrDisplay()} — ${pcrLabel()}`,
  );

  const turnoverNote = createMemo(() => {
    const top = analysisData().spikes[0];
    if (!top) return "";
    return top.activityType === "High churn"
      ? " Volume here is large relative to the OI change."
      : " Volume here is in line with the OI change.";
  });

  // The chain poll re-delivers the whole strike matrix even when nothing in
  // the OI-change distribution moved. A full notMerge setOption + resize drops
  // and re-creates the ECharts model, so gate the paint on the plotted content.
  let lastAppliedKey: string | undefined;

  async function applyOption(option: Record<string, unknown>, contentKey: string) {
    const lib = await loadEcharts();
    if (disposed || !chartEl || !lib) return;
    if (!chart) chart = lib.init(chartEl, null, { renderer: "svg" }) as ECharts.ECharts;
    if (contentKey === lastAppliedKey) return;
    lastAppliedKey = contentKey;
    chart.setOption(option, true);
    chart.resize();
  }

  createEffect(() => {
    const data = analysisData().chartData;
    const option = {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: palette.TOOLTIP_BG,
        borderColor: palette.TOOLTIP_BORDER,
        textStyle: {
          color: palette.OPTION_PAYOFF_TOOLTIP_TEXT,
          fontSize: typeSize("micro"),
        },
      },
      legend: {
        data: ["Call OI Chg", "Put OI Chg"],
        textStyle: { color: palette.TEXT_MUTED, fontSize: typeSize("micro") },
        bottom: 0,
      },
      grid: { top: 10, left: 60, right: 20, bottom: 40 },
      xAxis: { type: "value", axisLabel: { show: false }, splitLine: { show: false } },
      yAxis: {
        type: "category",
        data: data.map((d) => d.strike),
        axisLabel: { color: palette.TEXT_MUTED, fontSize: typeSize("micro"), fontWeight: fontWeights.semibold },
        axisLine: { show: false },
        axisTick: { show: false },
      },
      series: [
        {
          name: "Call OI Chg",
          type: "bar",
          stack: "total",
          label: { show: false },
          emphasis: { focus: "series" },
          data: data.map((d) => -Math.abs(d.ceChange)),
          itemStyle: { color: palette.POSITIVE, borderRadius: [2, 0, 0, 2] },
        },
        {
          name: "Put OI Chg",
          type: "bar",
          stack: "total",
          label: { show: false },
          emphasis: { focus: "series" },
          data: data.map((d) => Math.abs(d.peChange)),
          itemStyle: { color: palette.NEGATIVE, borderRadius: [0, 2, 2, 0] },
        },
      ],
    };
    const contentKey = data
      .map((d) => `${d.strike}:${d.ceChange}:${d.peChange}`)
      .join("|");
    void applyOption(option, contentKey);
  });

  onMount(() => {
    const handleResize = () => chart?.resize();
    window.addEventListener("resize", handleResize);
    onCleanup(() => window.removeEventListener("resize", handleResize));
  });

  onCleanup(() => {
    disposed = true;
    chart?.dispose();
    chart = undefined;
  });

  return (
    <Stack id="oi-analysis" className="oi-analysis w-full" spacing={1} data-testid="oi-analysis">
      <Box className="flex w-full items-center justify-center gap-2 p-2">
        <OptionAlerts strikeMatrix={props.strikeMatrix} spotPrice={props.spotPrice} />
      </Box>

      <div className="oi-analysis-grid grid w-full grid-cols-1 items-center justify-center gap-2 md:grid-cols-2">
        <div className="flex justify-center">
          <Stack spacing={1} className="oi-analysis-left w-full">
            <IVSkewChart strikeMatrix={props.strikeMatrix} spotPrice={props.spotPrice} />
            <CompactPanel className="oi-spikes-panel" data-testid="options-oi-spikes-panel">
              <Text size="xs" fw={800} c="primary" className="mb-2" style={{ "letter-spacing": "0.5px" }}>
                <IconActivity size={14} aria-hidden="true" /> INTENSITY (OI SPIKES)
              </Text>
              <Stack spacing={1} className="oi-spikes-list" data-testid="options-oi-spikes-list">
                <For each={analysisData().spikes}>
                  {(s, i) => (
                    <Box
                      className="oi-spike-item flex items-center justify-between bg-fin-surface p-2"
                      data-testid={`options-oi-spike-${i()}`}
                    >
                      <Stack spacing={0}>
                        <Box className="flex items-center gap-1">
                          <Text size="sm" fw={800} c={s.type === "CE" ? "success" : "error"}>
                            {s.type} {s.strike}
                          </Text>
                          <Badge size="sm" variant="light" color="secondary">
                            {s.activityType}
                          </Badge>
                        </Box>
                        <Text size="sm" c="dimmed">
                          {s.contract.trading_symbol}
                        </Text>
                      </Stack>
                      <Stack spacing={0} className="items-end">
                        <Text size="sm" fw={800} c="warning">
                          {s.changePct != null ? `+${s.changePct.toFixed(1)}%` : "—"}
                        </Text>
                        <Text size="sm" c="dimmed">
                          +{Math.round((s.change ?? 0) / 1000)}k
                        </Text>
                      </Stack>
                    </Box>
                  )}
                </For>
              </Stack>
            </CompactPanel>
          </Stack>
        </div>

        <div className="flex justify-center">
          <Stack spacing={1} className="oi-analysis-right w-full">
            <CompactPanel className="oi-distribution-panel" data-testid="options-oi-distribution-panel">
              <Text size="xs" fw={800} c="primary" className="mb-2" style={{ "letter-spacing": "0.5px" }}>
                <IconChartBar size={14} aria-hidden="true" /> OI CHANGE DISTRIBUTION
              </Text>
              <div
                ref={(el) => (chartEl = el)}
                className="oi-distribution-chart"
                data-testid="options-oi-distribution-chart"
                style={{ height: "360px", width: "100%" }}
              />
            </CompactPanel>
            <CompactPanel className="oi-sentiment-panel" data-testid="options-oi-sentiment-panel">
              <Box className="flex items-start">
                <Box>
                  <Text fw={800} size="sm">
                    MARKET CONTEXT
                  </Text>
                  <Text size="sm" className="mt-1" style={{ "line-height": 1.5 }}>
                    Aggressive position building seen at{" "}
                    <Text span fw={800} c="warning">
                      {analysisData().spikes[0]?.strike}
                    </Text>
                    .
                    {turnoverNote()}
                    <Text span c="dimmed" size="sm" className="mt-1.5 block" data-testid="options-pcr-read">
                      {pcrText()}
                    </Text>
                  </Text>
                </Box>
              </Box>
            </CompactPanel>
          </Stack>
        </div>
      </div>
    </Stack>
  );
}
