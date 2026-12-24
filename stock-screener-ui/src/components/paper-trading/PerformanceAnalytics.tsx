import { createSignal, createEffect, Show } from "solid-js";
import { Text, Loader, Center, SegmentedControl, Flex, typeSize } from "@/ui";
import { useStoreSnapshot } from "./storeSnapshot";
import { getPaperTradingState, subscribeToFields } from "../../state/paperTrading";
import { fetchAnalytics } from "../../api/paperTrading";
import { CompactPanel, CompactStat } from "../common/compact";
import { EChartSolid } from "./EChartSolid";
import type { AnalyticsData, DailyPnLPoint, EquityCurvePoint } from "../../types/paperTrading";
import { PERF_POSITIVE, PERF_NEGATIVE, POSITIVE, NEGATIVE, TEXT_MUTED } from "../../config/colors";
import { withAlpha } from "../../utils/color";
import { chartTooltip } from "@/utils/chart/tooltip";
const splitLine = { lineStyle: { color: withAlpha(TEXT_MUTED, 0.12) } };

function chartOption({
  xData,
  yFormatter,
  tooltipFormatter,
  series,
}: {
  xData: string[];
  yFormatter: string;
  tooltipFormatter?: (v: number) => string;
  series: any[];
}) {
  return {
    grid: { left: 44, right: 8, top: 8, bottom: 22 },
    tooltip: chartTooltip("axis", undefined, { valueFormatter: tooltipFormatter }),
    xAxis: { type: "category" as const, data: xData, axisLabel: { fontSize: typeSize("micro") }, splitLine },
    yAxis: { type: "value" as const, axisLabel: { fontSize: typeSize("micro"), formatter: yFormatter }, splitLine },
    series,
  };
}

const currencyFmt = (v: number) => `₹${v.toFixed(2)}`;
const pctFmt = (v: number) => `${v.toFixed(2)}%`;

function EquityCurveChart(props: { data: EquityCurvePoint[] }) {
  const option = () => {
    const isPositive = props.data.length > 0 && props.data[props.data.length - 1].cumulative_pnl >= 0;
    const lineColor = isPositive ? PERF_POSITIVE : PERF_NEGATIVE;
    return chartOption({
      xData: props.data.map((d) => d.date.slice(5)),
      yFormatter: "₹{value}",
      tooltipFormatter: currencyFmt,
      series: [
        {
          type: "line",
          data: props.data.map((d) => d.cumulative_pnl),
          smooth: true,
          lineStyle: { color: lineColor, width: 2 },
          areaStyle: { color: withAlpha(isPositive ? PERF_POSITIVE : PERF_NEGATIVE, 0.12) },
          showSymbol: false,
        },
      ],
    });
  };
  return <EChartSolid option={option} style={{ height: "140px" }} data-testid="equity-curve-chart" />;
}

function DailyPnLChart(props: { data: DailyPnLPoint[] }) {
  const option = () => chartOption({
    xData: props.data.map((d) => d.date.slice(5)),
    yFormatter: "₹{value}",
    tooltipFormatter: currencyFmt,
    series: [
      {
        type: "bar",
        data: props.data.map((d) => ({
          value: d.net_pnl,
          itemStyle: {
            color: d.net_pnl >= 0 ? POSITIVE : NEGATIVE,
            borderRadius: [2, 2, 0, 0],
          },
        })),
        barMaxWidth: 20,
      },
      {
        type: "line",
        data: [],
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: withAlpha(TEXT_MUTED, 0.3), type: "dashed", width: 1 },
          data: [{ yAxis: 0 }],
          label: { show: false },
        },
      },
    ],
  });
  return <EChartSolid option={option} style={{ height: "140px" }} data-testid="daily-pnl-chart" />;
}

function DrawdownChart(props: { data: any[] }) {
  const option = () => chartOption({
    xData: props.data.map((d) => d.date.slice(5)),
    yFormatter: "{value}%",
    tooltipFormatter: pctFmt,
    series: [
      {
        type: "line",
        data: props.data.map((d) => d.drawdown_pct),
        smooth: true,
        lineStyle: { color: NEGATIVE, width: 2 },
        areaStyle: { color: withAlpha(NEGATIVE, 0.12) },
        showSymbol: false,
      },
    ],
  });
  return <EChartSolid option={option} style={{ height: "120px" }} data-testid="drawdown-chart" />;
}

function MonthlyChart(props: { data: any[] }) {
  const option = () => chartOption({
    xData: props.data.map((d) => d.month),
    yFormatter: "₹{value}",
    tooltipFormatter: currencyFmt,
    series: [
      {
        type: "bar",
        data: props.data.map((d) => ({
          value: d.pnl,
          itemStyle: {
            color: d.pnl >= 0 ? POSITIVE : NEGATIVE,
            borderRadius: [2, 2, 0, 0],
          },
        })),
        barMaxWidth: 24,
      },
      {
        type: "line",
        data: [],
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: withAlpha(TEXT_MUTED, 0.3), type: "dashed", width: 1 },
          data: [{ yAxis: 0 }],
          label: { show: false },
        },
      },
    ],
  });
  return <EChartSolid option={option} style={{ height: "120px" }} data-testid="monthly-pnl-chart" />;
}

function SummaryCards(props: { summary: AnalyticsData["summary"] }) {
  const s = () => props.summary;
  return (
    <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1">
      <CompactStat label="Total" value={`₹${s().final_pnl.toFixed(0)}`} tone={s().final_pnl >= 0 ? "success" : "error"} valueSize="xs" labelSize="xs" />
      <CompactStat label="Win Rate" value={`${s().win_rate.toFixed(1)}%`} valueSize="xs" labelSize="xs" />
      <CompactStat label="PF" value={s().profit_factor === Infinity ? "∞" : s().profit_factor.toFixed(2)} tone={s().profit_factor >= 1 ? "success" : "error"} valueSize="xs" labelSize="xs" />
      <CompactStat label="Trades" value={s().total_trades.toString()} valueSize="xs" labelSize="xs" />
      <CompactStat label="Max DD" value={`${s().max_drawdown_pct.toFixed(1)}%`} tone={s().max_drawdown_pct > 0 ? "error" : undefined} valueSize="xs" labelSize="xs" />
      <CompactStat label="Avg Win" value={`₹${s().avg_win.toFixed(0)}`} tone="success" valueSize="xs" labelSize="xs" />
      <CompactStat label="Avg Loss" value={`₹${s().avg_loss.toFixed(0)}`} tone="error" valueSize="xs" labelSize="xs" />
      <CompactStat label="Costs" value={`₹${s().total_costs.toFixed(0)}`} tone="dimmed" valueSize="xs" labelSize="xs" />
    </div>
  );
}

export function PerformanceAnalytics() {
  // Analytics-only slice: live price ticks (positions) must not re-run the
  // four chart option builders below.
  const state = useStoreSnapshot(
    (callback) => subscribeToFields(["analyticsData", "analyticsLoading"], callback),
    getPaperTradingState,
  );
  const [daysBack, setDaysBack] = createSignal(30);

  createEffect(() => {
    fetchAnalytics(daysBack());
  });

  return (
    <Show
      when={!state().analyticsLoading}
      fallback={
        <Center h={400}>
          <Loader />
        </Center>
      }
    >
      <Show
        when={state().analyticsData}
        fallback={
          <Center h={200}>
            <Text c="dimmed">No analytics data available yet.</Text>
          </Center>
        }
      >
        {(data) => {
          const summary = () => data().summary;
          const dailyPnl = () => data().daily_pnl;
          const equityCurve = () => data().equity_curve;
          const drawdown = () => data().drawdown;
          const monthlyPnl = () => data().monthly_pnl;
          return (
            <Flex direction="column" gap="xs">
              <Flex justify="space-between" align="center">
                <Text fw={700} size="lg">Performance Analytics</Text>
                <SegmentedControl
                  size="xs"
                  color="info"
                  value={daysBack().toString()}
                  onChange={(v) => setDaysBack(Number(v))}
                  data={[
                    { label: "7d", value: "7" },
                    { label: "30d", value: "30" },
                    { label: "90d", value: "90" },
                  ]}
                />
              </Flex>

              <CompactPanel title="Summary">
                <SummaryCards summary={summary()} />
              </CompactPanel>

              <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                <CompactPanel title="Equity Curve">
                  <EquityCurveChart data={equityCurve()} />
                </CompactPanel>
                <CompactPanel title="Daily P&L">
                  <DailyPnLChart data={dailyPnl()} />
                </CompactPanel>
                <CompactPanel title="Drawdown">
                  <DrawdownChart data={drawdown()} />
                </CompactPanel>
                <CompactPanel title="Monthly P&L">
                  <MonthlyChart data={monthlyPnl()} />
                </CompactPanel>
              </div>
            </Flex>
          );
        }}
      </Show>
    </Show>
  );
}
