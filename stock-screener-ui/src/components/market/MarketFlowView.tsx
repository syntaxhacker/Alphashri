/**
 * Market → Vis "Signed turnover by sector" (chart-only surface).
 */
import { For, Show, createMemo } from "solid-js";
import { Box, Text, ToolbarRow, typeSize } from "@/ui";
import { EChartsHost } from "@/components/charts/EChartsHost";
import {
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { CURRENCIES, type CurrencyCode } from "@/config/currency";
import type { SectorFlowAggregateRow } from "./marketTreemap";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_CLASS } from "./vis/VisFrame";
import type { MarketRow } from "@/types/marketScreener";
import { formatSignedPct, isFiniteNumber as finite, medianFinite } from "./vis/visScale";

export const UNCLASSIFIED_SECTOR = "Unclassified";

export interface SectorFlowGroup {
  sector: string;
  /** Aggregate member count when the backend ships one; never recomputed. */
  members: number | null;
  turnover: number;
  signedTurnover: number;
  change: number | null;
  advances: number;
  declines: number;
  missingTurnover: number;
}

const numOr = (value: number | null | undefined, fallback: number | null): number | null =>
  finite(value) ? value : fallback;

/**
 * Presentation mapping of the backend's universe-level `sector_flow`
 * aggregates. This is the unfiltered path: no row is re-aggregated here;
 * absent aggregates yield no groups, which the view renders as its empty
 * state. When left-rail filters are active the view instead re-aggregates
 * the filtered rows via `sectorFlowFromRows` below.
 */
export function sectorFlowFromAggregates(
  rows: readonly SectorFlowAggregateRow[] | null | undefined,
): SectorFlowGroup[] {
  const result: SectorFlowGroup[] = [];
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    const rawSector = typeof row.sector === "string" ? row.sector.trim() : "";
    result.push({
      sector: rawSector || UNCLASSIFIED_SECTOR,
      members: numOr(row.members ?? row.stock_count, null),
      turnover: numOr(row.turnover, 0) ?? 0,
      signedTurnover: numOr(row.signed_turnover, 0) ?? 0,
      change: numOr(row.median_change, null),
      advances: numOr(row.advances, 0) ?? 0,
      declines: numOr(row.declines, 0) ?? 0,
      missingTurnover: numOr(row.missing ?? row.missing_turnover, 0) ?? 0,
    });
  }
  return result.sort((a, b) => b.turnover - a.turnover || a.sector.localeCompare(b.sector));
}

/**
 * Filtered-path mirror of backend `_sector_flow`
 * (`api/market_screen/snapshot.py`): rows with a non-finite `change` are
 * skipped entirely; the rest group by trimmed sector or "Unclassified".
 * Per row, traded value is finite `valueTraded`, else finite
 * `volume * close`, else counted missing; a missing traded value adds
 * nothing to turnover. Signed turnover follows the change sign
 * (+1 / −1 / 0), advances/declines count that same sign (0 is neither),
 * and `members` is the post-skip group size. Median change reuses
 * `medianFinite`, whose semantics match backend `_median_field` /
 * `_median_of`: finite values only, sorted ascending, empty → null,
 * even counts average the two middles. Sorted turnover desc, sector asc.
 */
export function sectorFlowFromRows(
  rows: readonly MarketRow[] | null | undefined,
): SectorFlowGroup[] {
  const bySector = new Map<string, MarketRow[]>();
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    if (!finite(row.change)) continue;
    const sector = (typeof row.sector === "string" ? row.sector.trim() : "") || UNCLASSIFIED_SECTOR;
    const members = bySector.get(sector);
    if (members) members.push(row);
    else bySector.set(sector, [row]);
  }
  const result: SectorFlowGroup[] = [];
  for (const [sector, members] of bySector) {
    let turnover = 0;
    let signedTurnover = 0;
    let missingTurnover = 0;
    let advances = 0;
    let declines = 0;
    for (const row of members) {
      const change = finite(row.change) ? row.change : 0;
      let traded: number | null = finite(row.valueTraded) ? row.valueTraded : null;
      if (traded === null && finite(row.volume) && finite(row.close)) {
        traded = row.volume * row.close;
      }
      if (traded !== null && finite(traded)) {
        turnover += traded;
        signedTurnover += traded * (change > 0 ? 1 : change < 0 ? -1 : 0);
      } else {
        missingTurnover += 1;
      }
      if (change > 0) advances += 1;
      else if (change < 0) declines += 1;
    }
    result.push({
      sector,
      members: members.length,
      turnover,
      signedTurnover,
      change: medianFinite(members.map((m) => m.change)),
      advances,
      declines,
      missingTurnover,
    });
  }
  return result.sort((a, b) => b.turnover - a.turnover || a.sector.localeCompare(b.sector));
}

export function flowExtent(groups: readonly SectorFlowGroup[]): number {
  let max = 0.5;
  for (const group of groups) {
    if (group.change !== null) max = Math.max(max, Math.abs(group.change));
  }
  return max;
}

export function formatAmount(value: number, currency: CurrencyCode = "INR", signed = false): string {
  const spec = CURRENCIES[currency];
  const rounded = Math.abs(value) < 0.5 ? 0 : value;
  const number = new Intl.NumberFormat(spec.grouping, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Math.abs(rounded));
  const sign = signed ? (rounded > 0 ? "+" : rounded < 0 ? "-" : "") : rounded < 0 ? "-" : "";
  return `${sign}${spec.symbol}${number}`;
}

export function flowSentence(group: SectorFlowGroup, currency: CurrencyCode): string {
  const word = group.signedTurnover >= 0 ? "inflow" : "outflow";
  return (
    `${group.sector} · turnover ${formatAmount(group.turnover, currency)} · ` +
    `signed turnover (proxy) ${formatAmount(group.signedTurnover, currency, true)} (${word}) · ` +
    `median change ${formatSignedPct(group.change)}` +
    (group.members !== null ? ` · ${group.members} members` : "") +
    ` · ${group.advances} advances / ${group.declines} declines` +
    (group.missingTurnover > 0 ? ` · ${group.missingTurnover} missing turnover` : "")
  );
}

/** Symmetric axis headroom so outside-end labels clear the longest bar (zero stays centred). */
const FLOW_AXIS_PAD = 1.25;

export interface MarketFlowOptionOpts {
  currency?: CurrencyCode;
}

interface FlowDatum {
  name: string;
  value: number;
  sector: string;
  turnover: number;
  signedTurnover: number;
  change: number | null;
  advances: number;
  declines: number;
  missingTurnover: number;
  members: number | null;
  itemStyle: { color: string; borderRadius: number[] };
  label: { position: string; distance: number };
}

/**
 * Pure ECharts option builder (BarRace `buildBarRaceOption` precedent): horizontal
 * diverging bars over the signed-descending order the CSS rows used, negative
 * left, symmetric value extent so zero stays centred, colours by sign from the
 * viz palette, labels outside the bar ends. Animation stays off: poll
 * updates must land still, not tween on every snapshot tick.
 */
export function buildMarketFlowOption(
  sortedGroups: readonly SectorFlowGroup[],
  opts: MarketFlowOptionOpts = {},
): Record<string, unknown> {
  const currency: CurrencyCode = opts.currency ?? "INR";
  const maxAbs = Math.max(1, ...sortedGroups.map((g) => Math.abs(g.signedTurnover)));
  const extent = maxAbs * FLOW_AXIS_PAD;
  const data: FlowDatum[] = sortedGroups.map((g) => {
    const inflow = g.signedTurnover >= 0;
    return {
      name: g.sector,
      value: g.signedTurnover,
      sector: g.sector,
      turnover: g.turnover,
      signedTurnover: g.signedTurnover,
      change: g.change,
      advances: g.advances,
      declines: g.declines,
      missingTurnover: g.missingTurnover,
      members: g.members,
      itemStyle: {
        color: inflow ? VIZ_UP : VIZ_DOWN,
        borderRadius: inflow ? [0, 4, 4, 0] : [4, 0, 0, 4],
      },
      label: { position: inflow ? "right" : "left", distance: 6 },
    };
  });
  const labelFormatter = (params: { value?: unknown; data?: FlowDatum }): string => {
    const raw = params?.data?.value;
    const value = finite(params?.value as number | null) ? (params.value as number) : finite(raw) ? raw : 0;
    return formatAmount(value as number, currency, true);
  };
  return {
    backgroundColor: "transparent",
    textStyle: {
      color: VIZ_TEXT,
      fontFamily: "ui-monospace, monospace",
      fontSize: typeSize("micro"),
    },
    animation: false,
    grid: { left: 8, right: 88, top: 16, bottom: 24, containLabel: true },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      formatter: (params: { data?: FlowDatum }) => {
        const d = params?.data;
        if (!d) return "";
        return (
          `${d.sector}: signed turnover ${formatAmount(d.signedTurnover, currency, true)} (proxy); ` +
          `turnover ${formatAmount(d.turnover, currency)}; ` +
          `median change ${formatSignedPct(d.change)}; ${d.advances} advances / ${d.declines} declines; ` +
          `${d.missingTurnover} missing turnover`
        );
      },
    },
    xAxis: {
      type: "value",
      min: -extent,
      max: extent,
      splitNumber: 4,
      axisLabel: {
        color: VIZ_MUTED,
        fontSize: typeSize("micro"),
        formatter: (value: number) => formatAmount(value, currency, true),
      },
      axisLine: { show: true, lineStyle: { color: VIZ_MUTED } },
      splitLine: { lineStyle: { color: VIZ_GRID, type: "dashed" } },
    },
    yAxis: {
      type: "category",
      data: sortedGroups.map((g) => g.sector),
      inverse: true,
      axisLabel: {
        color: VIZ_TEXT,
        fontSize: typeSize("micro"),
        overflow: "truncate",
        width: 200,
      },
      axisTick: { show: false },
      axisLine: { show: false },
    },
    series: [
      {
        id: "money-flow-bars",
        name: "Signed turnover (proxy)",
        type: "bar",
        data,
        barWidth: 14,
        label: {
          show: true,
          position: "right",
          distance: 6,
          color: VIZ_TEXT,
          fontSize: typeSize("micro"),
          fontFamily: "ui-monospace, monospace",
          valueAnimation: false,
          formatter: labelFormatter,
        },
        markLine: {
          silent: true,
          symbol: "none",
          label: { show: false },
          lineStyle: { color: VIZ_MUTED, width: 2 },
          data: [{ xAxis: 0 }],
        },
        emphasis: { focus: "self" },
      },
    ],
  };
}

const CSS = `
.mf-flow { display: flex; flex-direction: column; min-width: 0; min-height: 0; flex: 1; }
.mf-chart { width: 100%; min-width: 0; min-height: 0; flex: 1; }
`;

export function MarketFlowView(props: VisRenderProps) {
  const currency = (): CurrencyCode => props.currency ?? "INR";
  // Unfiltered: universe-level aggregates. Filtered (left rail active):
  // re-aggregate the filtered rows, mirroring the backend `_sector_flow`.
  const groups = createMemo(() =>
    props.hasActiveFilters
      ? sectorFlowFromRows(props.rows ?? [])
      : sectorFlowFromAggregates(props.aggregates?.sector_flow),
  );

  const totalSigned = createMemo(() => groups().reduce((s, g) => s + g.signedTurnover, 0));
  const inflowCount = createMemo(() => groups().filter((g) => g.signedTurnover > 0).length);
  const outflowCount = createMemo(() => groups().filter((g) => g.signedTurnover < 0).length);

  const sortedBars = createMemo(() =>
    [...groups()].sort((a, b) => b.signedTurnover - a.signedTurnover || a.sector.localeCompare(b.sector)),
  );

  const tooltip = (g: SectorFlowGroup) =>
    `${g.sector}: signed turnover ${formatAmount(g.signedTurnover, currency(), true)} (proxy); turnover ${formatAmount(g.turnover, currency())}; median change ${formatSignedPct(g.change)}; ${g.advances} advances / ${g.declines} declines; ${g.missingTurnover} missing turnover`;

  const chartOption = createMemo(() =>
    buildMarketFlowOption(sortedBars(), {
      currency: currency(),
    }),
  );

  // Mirrors the heatmap canvas pattern (role img + descriptive label): the
  // settled top inflow/outflow and sign counts name the chart for AT users.
  const canvasAriaLabel = createMemo(() => {
    const topIn = sortedBars().find((g) => g.signedTurnover > 0);
    const topOut = [...sortedBars()].reverse().find((g) => g.signedTurnover < 0);
    const topInText = topIn
      ? `${topIn.sector} ${formatAmount(topIn.signedTurnover, currency(), true)}`
      : "none";
    const topOutText = topOut
      ? `${topOut.sector} ${formatAmount(topOut.signedTurnover, currency(), true)}`
      : "none";
    return (
      `Signed turnover by sector: ${inflowCount()} inflow sectors, ${outflowCount()} outflow sectors; ` +
      `top inflow ${topInText}; top outflow ${topOutText}`
    );
  });

  return (
    <Box
      className="market-flow-view flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
      data-testid="market-flow-view"
    >
      <style data-testid="market-flow-css">{CSS}</style>

      <ToolbarRow gap={8} wrap={false} clip className="h-10 flex-shrink-0 border-b px-2" style={{ "border-color": VIZ_GRID }} data-testid="market-flow-toolbar">
        <Text span size="xs" fw={600} c={VIZ_TEXT} className="whitespace-nowrap shrink-0" data-testid="market-flow-title">
          Signed turnover by sector
        </Text>
        <Show when={props.hasActiveFilters && groups().length > 0}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap shrink-0"
            data-testid="market-flow-filtered-note"
          >
            Filtered subset · {props.rows?.length ?? 0} stocks
          </Text>
        </Show>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          truncate
          className="flex-1 min-w-0"
          data-testid="market-flow-definition"
          title="Signed turnover = Σ traded value × sign(day change) — proxy, not fund flows"
        >
          Signed turnover = Σ traded value × sign(day change) — proxy, not fund flows
        </Text>
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap shrink-0 font-mono tabular-nums" data-testid="market-flow-count">
          Net {formatAmount(totalSigned(), currency(), true)} · {inflowCount()} in / {outflowCount()} out · {groups().length} sectors
        </Text>
      </ToolbarRow>

      <Show
        when={groups().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="market-flow-empty">
            <Text span size="sm" c={VIZ_MUTED}>
              No sector data in the current filter.
            </Text>
          </Box>
        }
      >
        <Box className="mf-flow flex-1 min-w-0 min-h-0 p-3" data-testid="market-flow-layout">
          <EChartsHost
            option={chartOption}
            notMerge={false}
            data-testid="market-flow-bars"
            label={canvasAriaLabel()}
            class="mf-chart"
          />

          {/* Accessible counterpart of the canvas bars (BarRace sr-list precedent). */}
          <ol className="sr-only" data-testid="market-flow-sr-list" aria-label="Sector diverging flow">
            <For each={sortedBars()}>
              {(group, index) => (
                <li
                  data-testid={`market-flow-bar-${index()}`}
                  data-sector={group.sector}
                  aria-label={tooltip(group)}
                  title={tooltip(group)}
                >
                  <span data-testid={`market-flow-bar-name-${index()}`}>{group.sector}</span>{" "}
                  <span data-testid={`market-flow-bar-meta-${index()}`}>
                    {formatAmount(group.signedTurnover, currency(), true)} · {formatSignedPct(group.change)}
                    {group.members !== null ? ` · ${group.members}` : ""}
                  </span>
                </li>
              )}
            </For>
          </ol>
        </Box>
      </Show>
    </Box>
  );
}
