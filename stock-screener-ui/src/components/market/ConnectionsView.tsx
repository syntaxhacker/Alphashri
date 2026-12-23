import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
} from "solid-js";
import {
  Box,
  Button,
  SegmentedControl,
  Skeleton,
  Text,
  TextInput,
  ToolbarRow,
  TYPE_SCALE,
  typeSize,
} from "@/ui";
import {
  alpha,
  CHART_AXIS,
  CHART_GRID,
  CHART_LABEL,
  CHART_MUTED,
  CHART_SERIES,
  VIZ_BG,
  VIZ_PANEL,
} from "@/ui/palette";
import { EChart } from "@/components/common/EChart";
import { TreeSelect } from "@/components/common/TreeSelect";
import type { IndiaTreeNode } from "@/config/indianMarketTree";
import { EmptyState } from "@/components/common/states";
import { escapeHtml } from "@/utils/html";
import {
  fetchMarketConnections,
  type ConnectionEdge,
  type ConnectionKind,
  type ConnectionMember,
  type ConnectionNode,
  type ConnectionsUniverse,
  type MarketConnectionsResponse,
} from "@/api/marketConnections";
import type { VisRenderProps } from "./MarketMapView";

export const KIND_COLORS: Record<ConnectionKind, string> = {
  index: CHART_SERIES[0]!,
  sector: CHART_SERIES[3]!,
  theme: CHART_SERIES[6]!,
};
export const KIND_LABELS: Record<ConnectionKind, string> = {
  index: "Index",
  sector: "Sector",
  theme: "Theme",
};

const SANKEY_MARGIN_Y = 16;
const SANKEY_MIN_BAR = 6;
/** Plot size assumed before the first ResizeObserver reading (never a rendered fixed height). */
const CHART_FALLBACK_HEIGHT = 640;
const CHART_FALLBACK_WIDTH = 1200;
const DRILL_CAP = 200;

/** Minimum-flow presets as a share of the chosen source's total weight. */
export const CONNECTIONS_MIN_FLOW_PCT_OPTIONS = [1, 3, 5] as const;
export type ConnectionsMinFlowPct =
  (typeof CONNECTIONS_MIN_FLOW_PCT_OPTIONS)[number];
/**
 * ≥3% by default: a broad India source (NIFTY 500) overlaps 50+ indices plus
 * sectors/themes, so 1% keeps dozens of slivers at 1600px while 5% hides real
 * sector/theme links; 3% keeps the groups that carry the source readable.
 */
export const DEFAULT_CONNECTIONS_MIN_FLOW_PCT: ConnectionsMinFlowPct = 3;
/** Matrix rows/cols: the 16 highest total-overlap nodes (see overlapNodeScores). */
export const CONNECTIONS_MATRIX_TOP_N = 16;

export function sankeySideMargin(labels: readonly string[], minMargin = 160): number {
  const longest = labels.reduce((max, label) => Math.max(max, label?.length ?? 0), 0);
  return Math.min(300, Math.max(minMargin, Math.ceil(longest * 7) + 24));
}

export function sankeyNodeGap(plotHeight: number, maxColumnNodes: number): number {
  const nodes = Math.max(1, Math.floor(maxColumnNodes) || 1);
  const height =
    Number.isFinite(plotHeight) && plotHeight > 0
      ? plotHeight
      : CHART_FALLBACK_HEIGHT - SANKEY_MARGIN_Y * 2;
  return Math.min(16, Math.max(6, Math.floor((height - nodes * SANKEY_MIN_BAR) / nodes)));
}

/**
 * Minimum centre-to-centre spacing for two-line right-hand Sankey labels.
 * The series label now carries the micro type scale's 16px lineHeight, so a
 * two-line box is ~28px (12px glyphs on a 16px pitch); centres must clear
 * that box plus a visible gap (44px) or neighbouring labels read as one
 * continuous block. ECharts' sankey view ignores the series
 * `labelLayout.hideOverlap` knob, so the builder has to declutter itself
 * from the layout it is about to hand over.
 */
export const SANKEY_RIGHT_LABEL_MIN_SPACING_PX = 44;

/**
 * Which right-column labels survive at a given plot height, in node order.
 * Centres replay the Sankey column stack (bars proportional to flow, joined
 * by `nodeGap`); candidates are taken largest-flow first and kept only when
 * their centre clears every kept label by the spacing above, so a dense
 * column thins to the biggest flows instead of piling up. Tooltip, click
 * drill and node data are unaffected — only the painted label goes away.
 */
export function sankeyRightLabelVisibility(
  values: readonly number[],
  plotHeight: number,
  nodeGap: number,
): boolean[] {
  const visible = values.map(() => true);
  if (values.length <= 1 || !Number.isFinite(plotHeight) || plotHeight <= 0) {
    return visible;
  }
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (!(total > 0)) return visible;
  const gap = Number.isFinite(nodeGap) && nodeGap > 0 ? nodeGap : 0;
  const barScale = Math.max(0, plotHeight - gap * (values.length - 1)) / total;
  const centers: number[] = [];
  let cursor = 0;
  for (const value of values) {
    const barHeight = Math.max(0, value) * barScale;
    centers.push(cursor + barHeight / 2);
    cursor += barHeight + gap;
  }
  const byFlowDesc = values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => b.value - a.value || a.index - b.index);
  const keptCenters: number[] = [];
  for (const candidate of byFlowDesc) {
    const center = centers[candidate.index]!;
    if (keptCenters.every((kept) => Math.abs(kept - center) >= SANKEY_RIGHT_LABEL_MIN_SPACING_PX)) {
      keptCenters.push(center);
    } else {
      visible[candidate.index] = false;
    }
  }
  return visible;
}

export type DrillSelection = { title: string; symbols: string[] };

type LoadPhase =
  | { status: "loading" }
  | { status: "ready"; data: MarketConnectionsResponse }
  | { status: "empty" }
  | { status: "error"; message: string };

const finiteOr = (value: number | null | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

// Within one graph all members share one unit system (India = ₹Cr, US = USD B),
// so a missing value falls through to the other unit and then to a count weight
// of one shared member; real mcaps pass through unchanged.
const effectiveMcap = (member: ConnectionMember | null | undefined): number => {
  const cr = finiteOr(member?.mcap_cr);
  if (cr > 0) return cr;
  const usdB = finiteOr(member?.mcap_usd_b);
  return usdB > 0 ? usdB : 0;
};

const memberWeight = (member: ConnectionMember | null | undefined): number => {
  const value = effectiveMcap(member);
  return value > 0 ? value : 1;
};

const edgeWeight = (edge: ConnectionEdge): number => {
  const mcapCr = finiteOr(edge?.shared_mcap_cr);
  if (mcapCr > 0) return mcapCr;
  const usdB = finiteOr(edge?.shared_usd_b);
  return usdB > 0 ? usdB : finiteOr(edge?.shared_symbols);
};

export type ConnectionsWeightMode = "inr" | "usd" | "count";

/** Unit system of a payload's caps: ₹Cr wins, then USD B, else shared-member counts. */
export function connectionsWeightMode(
  graph: MarketConnectionsResponse | null | undefined,
): ConnectionsWeightMode {
  if (!graph) return "count";
  const members = (graph.nodes ?? []).flatMap((node) => node.members ?? []);
  const edges = graph.edges ?? [];
  const hasInr =
    members.some((member) => finiteOr(member.mcap_cr) > 0) ||
    edges.some((edge) => finiteOr(edge.shared_mcap_cr) > 0);
  if (hasInr) return "inr";
  const hasUsd =
    members.some((member) => finiteOr(member.mcap_usd_b) > 0) ||
    edges.some((edge) => finiteOr(edge.shared_usd_b) > 0);
  return hasUsd ? "usd" : "count";
}

/** Count mode: payload has members/edges but no positive mcap in either unit anywhere. */
export function isCountWeightedConnections(
  graph: MarketConnectionsResponse | null | undefined,
): boolean {
  if (!graph) return false;
  const hasData =
    (graph.nodes ?? []).some((node) => (node.members ?? []).length > 0) ||
    (graph.edges ?? []).length > 0;
  return hasData && connectionsWeightMode(graph) === "count";
}

export function formatMcapCr(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `₹${Math.round(value).toLocaleString("en-IN")} Cr`;
}

/** USD billions as compact dollars ($40B, $1T, $500M), never ₹Cr; manual 1dp trim so output is ICU-independent. */
export function formatMcapUsdB(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const trimmed1dp = (n: number): string => {
    const text = n.toFixed(1);
    return text.endsWith(".0") ? text.slice(0, -2) : text;
  };
  if (abs >= 1000) return `${sign}$${trimmed1dp(abs / 1000)}T`;
  if (abs >= 1) {
    if (Math.round(abs * 10) / 10 >= 1000) return `${sign}$${trimmed1dp(abs / 1000)}T`;
    return `${sign}$${trimmed1dp(abs)}B`;
  }
  return `${sign}$${Math.round(abs * 1000)}M`;
}

/** A member's own cap in its payload unit: ₹Cr when positive, else USD B, else "—". */
export function formatMemberMcap(member: ConnectionMember | null | undefined): string {
  const mcapCr = member?.mcap_cr;
  if (finiteOr(mcapCr) > 0) return formatMcapCr(mcapCr);
  const usdB = member?.mcap_usd_b;
  if (typeof usdB === "number" && Number.isFinite(usdB)) return formatMcapUsdB(usdB);
  return formatMcapCr(mcapCr);
}

/** A shared weight in its payload unit: USD B, ₹Cr, or a member count in count mode. */
export function formatSharedValue(
  value: number | null | undefined,
  mode: ConnectionsWeightMode,
): string {
  if (mode === "usd") return formatMcapUsdB(value);
  if (mode === "count") {
    return typeof value === "number" && Number.isFinite(value) ? `${value}` : "—";
  }
  return formatMcapCr(value);
}

/** Compact cell rendering of a shared weight; same units, fewer characters. */
function formatCompactSharedValue(
  value: number | null | undefined,
  mode: ConnectionsWeightMode,
): string {
  if (mode === "usd") return formatMcapUsdB(value);
  if (mode === "count") {
    return typeof value === "number" && Number.isFinite(value) ? `${value}` : "—";
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const trim1dp = (n: number): string => {
    const text = n.toFixed(1);
    return text.endsWith(".0") ? text.slice(0, -2) : text;
  };
  if (Math.abs(value) >= 100000) return `₹${trim1dp(value / 100000)}L Cr`;
  if (Math.abs(value) >= 1000) return `₹${trim1dp(value / 1000)}k Cr`;
  return formatMcapCr(value);
}

/** Share of a total as `85.7%` / `100%`; em dash when the total carries no weight. */
export function formatSharePct(
  value: number | null | undefined,
  total: number | null | undefined,
): string {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    typeof total !== "number" ||
    !Number.isFinite(total) ||
    total <= 0
  ) {
    return "—";
  }
  const pct = (value / total) * 100;
  const text = pct.toFixed(1);
  return `${text.endsWith(".0") ? text.slice(0, -2) : text}%`;
}

function dedupeMembers(members: ConnectionMember[]): ConnectionMember[] {
  const seen = new Set<string>();
  const out: ConnectionMember[] = [];
  for (const member of members) {
    if (!member?.symbol || seen.has(member.symbol)) continue;
    seen.add(member.symbol);
    out.push(member);
  }
  return out;
}

/** A node's own total weight: its deduped members under the shipped memberWeight rule. */
export function connectionNodeTotalWeight(node: ConnectionNode): number {
  return dedupeMembers(node?.members ?? []).reduce(
    (total, member) => total + memberWeight(member),
    0,
  );
}

export function sortMembersByMcap(members: ConnectionMember[]): ConnectionMember[] {
  return [...members].sort((a, b) => {
    const diff = effectiveMcap(b) - effectiveMcap(a);
    if (diff !== 0) return diff;
    return a.symbol.localeCompare(b.symbol);
  });
}

/** Members present in every listed node, mcap-desc; records from the first listed node. */
export function intersectionMembers(
  graph: MarketConnectionsResponse,
  nodeIds: string[],
): ConnectionMember[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node] as const));
  const sets = nodeIds.map((id) => byId.get(id)).filter((node): node is ConnectionNode => !!node);
  if (sets.length === 0) return [];
  const [first, ...rest] = sets as [ConnectionNode, ...ConnectionNode[]];
  const restSets = rest.map((node) => new Set(dedupeMembers(node.members).map((m) => m.symbol)));
  return sortMembersByMcap(
    dedupeMembers(first.members).filter((member) => restSets.every((set) => set.has(member.symbol))),
  );
}

interface SankeyDatum {
  name: string;
  displayLabel: string;
  nodeId?: string | null;
  kind?: ConnectionKind | null;
  sharedValue: number;
  itemStyle: { color: string };
  label: { position: "left" | "right"; color: string; show?: boolean };
  /** False when the right-hand label was decluttered away (see sankeyRightLabelVisibility). */
  labelVisible?: boolean;
  drillTitle: string;
  drillSymbols: string[];
  collapsedLabels?: string[];
}

interface SankeyLinkDatum {
  source: string;
  target: string;
  value: number;
  drillTitle: string;
  drillSymbols: string[];
  collapsedLabels?: string[];
  lineStyle: { color: string; opacity: number };
}

export interface ConnectionsSankey {
  option: Record<string, unknown>;
  nodes: SankeyDatum[];
  links: SankeyLinkDatum[];
  source: ConnectionNode | null;
}

export interface BuildConnectionsSankeyOptions {
  /** Groups below this % of the source total collapse into the Other node. */
  minFlowPct?: number;
  plotHeight?: number;
}

const KIND_BLOCK_ORDER: Record<ConnectionKind, number> = { index: 0, sector: 1, theme: 2 };

/**
 * Two-column Sankey: the chosen source (left) → every other group (right),
 * one honest link per group — no fabricated middle column or fractional
 * splitting. A member in several groups appears in several links, so link
 * values sum to more than the source total. Groups are ordered by kind
 * block (indices, sectors, themes), value-desc within a block (id tiebreak),
 * which is also the node/link array order (no ECharts sort knobs). Groups
 * below `minFlowPct` of the source total collapse into one Other node last.
 * Right-hand labels whose centres would collide at the plot height are
 * suppressed largest-flow-first (sankeyRightLabelVisibility); the left
 * source label always shows. A bare number ≤10 reads as minFlowPct, a larger
 * number as plotHeight, so the old plotHeight-only call still works.
 */
export function buildConnectionsSankey(
  graph: MarketConnectionsResponse,
  sourceId: string,
  options?: BuildConnectionsSankeyOptions | number,
): ConnectionsSankey {
  const parsed: BuildConnectionsSankeyOptions =
    typeof options === "number"
      ? options > 0 && options <= 10
        ? { minFlowPct: options }
        : { plotHeight: options }
      : (options ?? {});
  const minFlowPct =
    typeof parsed.minFlowPct === "number" &&
    Number.isFinite(parsed.minFlowPct) &&
    parsed.minFlowPct > 0
      ? Math.min(100, parsed.minFlowPct)
      : DEFAULT_CONNECTIONS_MIN_FLOW_PCT;
  const plotHeight =
    typeof parsed.plotHeight === "number" &&
    Number.isFinite(parsed.plotHeight) &&
    parsed.plotHeight > 0
      ? parsed.plotHeight
      : CHART_FALLBACK_HEIGHT - SANKEY_MARGIN_Y * 2;

  const nodesIn = graph?.nodes ?? [];
  const byId = new Map(nodesIn.map((node) => [node.id, node] as const));
  const source = byId.get(sourceId) ?? nodesIn[0] ?? null;
  if (!source) {
    return { option: { series: [{ type: "sankey", data: [], links: [] }] }, nodes: [], links: [], source: null };
  }
  const sourceMembers = dedupeMembers(source.members);
  const sourceTotal = sourceMembers.reduce((total, member) => total + memberWeight(member), 0);
  const weightMode = connectionsWeightMode(graph);

  interface GroupEntry {
    node: ConnectionNode;
    value: number;
    members: ConnectionMember[];
  }
  const entries: GroupEntry[] = nodesIn
    .filter((node) => node.id !== source.id)
    .map((node) => {
      const symbols = new Set(dedupeMembers(node.members).map((m) => m.symbol));
      const members = sourceMembers.filter((member) => symbols.has(member.symbol));
      return {
        node,
        value: members.reduce((total, member) => total + memberWeight(member), 0),
        members,
      };
    })
    .filter((entry) => entry.value > 0)
    .sort(
      (a, b) =>
        KIND_BLOCK_ORDER[a.node.kind] - KIND_BLOCK_ORDER[b.node.kind] ||
        b.value - a.value ||
        a.node.id.localeCompare(b.node.id),
    );
  // Epsilon keeps a group sitting exactly on the threshold visible.
  const cutoff = sourceTotal * (minFlowPct / 100);
  const threshold = cutoff - Math.max(1e-9, cutoff * 1e-9);
  const visible = entries.filter((entry) => entry.value >= threshold);
  const collapsed = entries.filter((entry) => entry.value < threshold);

  const SRC = `src:${source.id}`;
  const sortedSymbols = (members: ConnectionMember[]): string[] =>
    sortMembersByMcap(members).map((member) => member.symbol);

  const nodes: SankeyDatum[] = [
    {
      name: SRC,
      displayLabel: source.label,
      nodeId: source.id,
      kind: source.kind,
      sharedValue: sourceTotal,
      itemStyle: { color: KIND_COLORS[source.kind] },
      label: { position: "left", color: CHART_LABEL, show: true },
      labelVisible: true,
      drillTitle: source.label,
      drillSymbols: sortedSymbols(sourceMembers),
    },
  ];
  const links: SankeyLinkDatum[] = [];

  for (const entry of visible) {
    const name = `grp:${entry.node.id}`;
    const title = `${source.label} ∩ ${entry.node.label}`;
    const symbols = sortedSymbols(entry.members);
    nodes.push({
      name,
      displayLabel: entry.node.label,
      nodeId: entry.node.id,
      kind: entry.node.kind,
      sharedValue: entry.value,
      itemStyle: { color: KIND_COLORS[entry.node.kind] },
      label: { position: "right", color: CHART_LABEL },
      drillTitle: title,
      drillSymbols: symbols,
    });
    links.push({
      source: SRC,
      target: name,
      value: entry.value,
      drillTitle: title,
      drillSymbols: symbols,
      lineStyle: { color: "gradient", opacity: 0.45 },
    });
  }

  if (collapsed.length > 0) {
    const otherLabel = `Other (${collapsed.length} groups)`;
    const collapsedLabels = collapsed.map((entry) => entry.node.label);
    const collapsedSymbols = new Set(collapsed.flatMap((entry) => entry.members.map((m) => m.symbol)));
    const otherMembers = sourceMembers.filter((member) => collapsedSymbols.has(member.symbol));
    const otherValue = collapsed.reduce((total, entry) => total + entry.value, 0);
    const title = `${source.label} ∩ ${otherLabel}`;
    const symbols = sortedSymbols(otherMembers);
    nodes.push({
      name: "other",
      displayLabel: otherLabel,
      nodeId: null,
      kind: null,
      sharedValue: otherValue,
      itemStyle: { color: CHART_MUTED },
      label: { position: "right", color: CHART_LABEL },
      drillTitle: title,
      drillSymbols: symbols,
      collapsedLabels,
    });
    links.push({
      source: SRC,
      target: "other",
      value: otherValue,
      drillTitle: title,
      drillSymbols: symbols,
      collapsedLabels,
      lineStyle: { color: "gradient", opacity: 0.45 },
    });
  }

  const nodeGap = sankeyNodeGap(plotHeight, Math.max(1, nodes.length - 1));
  // Right-hand labels only: at ~37 groups the two-line labels pile onto each
  // other (the sankey view ignores labelLayout.hideOverlap). Keep the labels
  // whose centres clear the spacing at this plot height, largest flow first;
  // the source (left) label, node data, tooltips and drill stay untouched.
  const rightVisibility = sankeyRightLabelVisibility(
    nodes.slice(1).map((datum) => datum.sharedValue),
    plotHeight,
    nodeGap,
  );
  nodes.slice(1).forEach((datum, index) => {
    const show = rightVisibility[index] ?? true;
    datum.label = { ...datum.label, show };
    datum.labelVisible = show;
  });

  const left = sankeySideMargin(
    [source.label, formatSharedValue(sourceTotal, weightMode)],
    120,
  );
  const right = sankeySideMargin(
    nodes
      .slice(1)
      .flatMap((datum) => [datum.displayLabel, formatSharedValue(datum.sharedValue, weightMode)]),
  );
  const option = {
    tooltip: {
      trigger: "item",
      formatter: (params: {
        data?: {
          drillTitle?: string;
          value?: number;
          sharedValue?: number;
          collapsedLabels?: string[];
        };
        value?: number;
      }) => {
        const datum = params.data;
        const title = escapeHtml(datum?.drillTitle ?? "");
        const value = datum?.value ?? datum?.sharedValue ?? params.value;
        if (!title || typeof value !== "number") return title;
        const unit =
          weightMode === "usd"
            ? `shared mcap ${formatMcapUsdB(value)}`
            : weightMode === "count"
              ? `shared members ${value}`
              : `shared mcap ${formatMcapCr(value)}`;
        const includes = datum?.collapsedLabels?.length
          ? `<br/>Includes: ${escapeHtml(datum.collapsedLabels.join(", "))}`
          : "";
        return `${title}<br/>${unit}${includes}`;
      },
    },
    series: [
      {
        type: "sankey",
        // Host resizes synchronously after the lazy first paint; animated labels then truncate permanently.
        animation: false,
        // No relaxation passes: the builder replays the proportional column
        // stack to declutter right labels, and ECharts' relax iterations
        // would shift nodes off those centres and re-collide kept labels.
        layoutIterations: 0,
        left,
        right,
        top: SANKEY_MARGIN_Y,
        bottom: SANKEY_MARGIN_Y,
        nodeWidth: 12,
        nodeGap,
        draggable: false,
        emphasis: { focus: "adjacency" },
        label: {
          show: true,
          color: CHART_LABEL,
          fontSize: typeSize("micro"),
          // Explicit pitch from the type scale: the ECharts default renders
          // the formatter's two lines ~8px apart at 12px, so the name strikes
          // through the value on the source and every right-hand label.
          lineHeight: TYPE_SCALE.micro.lineHeight,
          formatter: (params: {
            data?: { displayLabel?: string; sharedValue?: number; labelVisible?: boolean };
            name?: string;
          }) => {
            if (params.data?.labelVisible === false) return "";
            const label = params.data?.displayLabel ?? params.name ?? "";
            const shared = params.data?.sharedValue;
            return typeof shared === "number"
              ? `${label}\n${formatSharedValue(shared, weightMode)}`
              : label;
          },
        },
        labelLayout: { hideOverlap: true },
        lineStyle: { color: "gradient", opacity: 0.45, curveness: 0.5 },
        itemStyle: { borderWidth: 0, borderRadius: 2 },
        data: nodes,
        links,
      },
    ],
  };
  return { option: option as Record<string, unknown>, nodes, links, source };
}

export interface MatrixNodeInfo {
  id: string;
  label: string;
  kind: ConnectionKind;
  /** Total overlap: summed edgeWeight over every incident edge. */
  score: number;
  /** The node's own total weight (deduped memberWeight sum); % smaller uses this. */
  totalWeight: number;
}

export interface MatrixCellDatum {
  /** Heatmap coordinate [col, row, value]; diagonal value is null (masked). */
  value: [number, number, number | null];
  rowId: string;
  colId: string;
  rowLabel: string;
  colLabel: string;
  isDiagonal: boolean;
  sharedValue: number;
  /** Shared value as a share of the smaller node's totalWeight, or null. */
  pctOfSmaller: number | null;
  itemStyle?: { color: string };
}

export interface ConnectionsMatrix {
  option: Record<string, unknown>;
  nodes: MatrixNodeInfo[];
  matrix: number[][];
  data: MatrixCellDatum[];
}

export interface BuildConnectionsMatrixOptions {
  topN?: number;
  plotWidth?: number;
  plotHeight?: number;
}

/** Total-overlap score per node id, used for the matrix top-N cut. */
export function overlapNodeScores(graph: MarketConnectionsResponse): Map<string, number> {
  const scores = new Map<string, number>();
  for (const edge of graph?.edges ?? []) {
    const value = edgeWeight(edge);
    if (!(value > 0)) continue;
    scores.set(edge.source, (scores.get(edge.source) ?? 0) + value);
    scores.set(edge.target, (scores.get(edge.target) ?? 0) + value);
  }
  return scores;
}

/**
 * Overlap matrix over the top-N nodes by total-overlap score: cell (row, col)
 * is the pair's shared value (edgeWeight), symmetric. The diagonal is masked
 * (transparent, no value) because a group trivially overlaps itself — showing
 * its total there would read as a self-overlap; the tooltip states the mask
 * and gives the node's total instead. Cell labels print only when the
 * measured cell is wide enough to hold them (the CorrelationHeatmap gate),
 * sized from plotWidth/plotHeight; absent sizes fall back to a full-panel
 * assumption so the pure builder still prints labels in tests.
 */
export function buildConnectionsMatrix(
  graph: MarketConnectionsResponse,
  options?: BuildConnectionsMatrixOptions | number,
): ConnectionsMatrix {
  const parsed: BuildConnectionsMatrixOptions =
    typeof options === "number" ? { topN: options } : (options ?? {});
  const topN =
    typeof parsed.topN === "number" && Number.isFinite(parsed.topN) && parsed.topN > 0
      ? Math.floor(parsed.topN)
      : CONNECTIONS_MATRIX_TOP_N;
  const plotWidth =
    typeof parsed.plotWidth === "number" && Number.isFinite(parsed.plotWidth) && parsed.plotWidth > 0
      ? parsed.plotWidth
      : CHART_FALLBACK_WIDTH;
  const plotHeight =
    typeof parsed.plotHeight === "number" &&
    Number.isFinite(parsed.plotHeight) &&
    parsed.plotHeight > 0
      ? parsed.plotHeight
      : CHART_FALLBACK_HEIGHT;

  const byId = new Map((graph?.nodes ?? []).map((node) => [node.id, node] as const));
  const scores = overlapNodeScores(graph);
  const nodes: MatrixNodeInfo[] = [...scores.entries()]
    .filter(([id]) => byId.has(id))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, topN)
    .map(([id, score]) => {
      const node = byId.get(id)!;
      return {
        id,
        label: node.label,
        kind: node.kind,
        score,
        totalWeight: connectionNodeTotalWeight(node),
      };
    });

  const indexOf = new Map(nodes.map((node, index) => [node.id, index] as const));
  const matrix = nodes.map(() => nodes.map(() => 0));
  for (const edge of graph?.edges ?? []) {
    const i = indexOf.get(edge.source);
    const j = indexOf.get(edge.target);
    if (i === undefined || j === undefined || i === j) continue;
    const value = edgeWeight(edge);
    matrix[i]![j] = value;
    matrix[j]![i] = value;
  }

  const weightMode = connectionsWeightMode(graph);
  const data: MatrixCellDatum[] = [];
  let maxValue = 0;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = 0; j < nodes.length; j++) {
      const row = nodes[i]!;
      const col = nodes[j]!;
      if (i === j) {
        data.push({
          value: [j, i, null],
          rowId: row.id,
          colId: col.id,
          rowLabel: row.label,
          colLabel: col.label,
          isDiagonal: true,
          sharedValue: 0,
          pctOfSmaller: null,
          itemStyle: { color: "transparent" },
        });
        continue;
      }
      const value = matrix[i]?.[j] ?? 0;
      if (value > maxValue) maxValue = value;
      const smaller = Math.min(row.totalWeight, col.totalWeight);
      data.push({
        value: [j, i, value],
        rowId: row.id,
        colId: col.id,
        rowLabel: row.label,
        colLabel: col.label,
        isDiagonal: false,
        sharedValue: value,
        pctOfSmaller: smaller > 0 ? value / smaller : null,
      });
    }
  }

  const labels = nodes.map((node) => node.label);
  const leftMargin = Math.min(200, sankeySideMargin(labels, 120));
  const gridTop = 40;
  const gridBottom = labels.length > 0 ? 100 : 24;
  const gridRight = 16;
  const cellWidth =
    labels.length > 0 ? Math.max(0, plotWidth - leftMargin - gridRight) / labels.length : 0;
  const cellHeight =
    labels.length > 0 ? Math.max(0, plotHeight - gridTop - gridBottom) / labels.length : 0;
  // Same gate as CorrelationHeatmap: below ~54px wide a compact value overlaps
  // the cell border; height only needs to clear the label line.
  const showCellLabels = cellWidth >= 54 && cellHeight >= 20;
  const cellFontSize = cellWidth >= 76 ? typeSize("label") : typeSize("micro");

  const cellText = (datum: MatrixCellDatum): string =>
    datum.isDiagonal || !(datum.sharedValue > 0)
      ? ""
      : formatCompactSharedValue(datum.sharedValue, weightMode);

  const option = {
    tooltip: {
      trigger: "item",
      formatter: (params: { data?: MatrixCellDatum }) => {
        const datum = params.data;
        if (!datum) return "";
        if (datum.isDiagonal) {
          const total = nodes.find((node) => node.id === datum.rowId)?.totalWeight ?? 0;
          const unit =
            weightMode === "count"
              ? `total members ${total}`
              : `total mcap ${formatSharedValue(total, weightMode)}`;
          return `${escapeHtml(datum.rowLabel)}<br/>self-overlap masked<br/>${unit}`;
        }
        const unit =
          weightMode === "count"
            ? `shared members ${datum.sharedValue}`
            : `shared mcap ${formatSharedValue(datum.sharedValue, weightMode)}`;
        const pct =
          typeof datum.pctOfSmaller === "number"
            ? ` · ${formatSharePct(datum.pctOfSmaller, 1)} of smaller node`
            : "";
        return `${escapeHtml(datum.rowLabel)} ∩ ${escapeHtml(datum.colLabel)}<br/>${unit}${pct}`;
      },
    },
    grid: { left: leftMargin, right: gridRight, top: gridTop, bottom: gridBottom },
    xAxis: {
      type: "category",
      data: labels,
      axisLabel: {
        color: CHART_LABEL,
        fontSize: typeSize("micro"),
        rotate: 45,
        interval: 0,
      },
      axisLine: { lineStyle: { color: CHART_AXIS } },
      axisTick: { show: false },
      splitArea: { show: false },
    },
    yAxis: {
      type: "category",
      data: labels,
      // Ranked order reads top-to-bottom, matching the ranked columns.
      inverse: true,
      axisLabel: {
        color: CHART_LABEL,
        fontSize: typeSize("micro"),
        width: Math.max(40, leftMargin - 8),
        overflow: "truncate",
      },
      axisLine: { lineStyle: { color: CHART_AXIS } },
      axisTick: { show: false },
      splitArea: { show: false },
    },
    visualMap: {
      type: "continuous",
      min: 0,
      max: maxValue > 0 ? maxValue : 1,
      calculable: false,
      orient: "horizontal",
      right: 8,
      top: 0,
      itemWidth: 120,
      itemHeight: 8,
      textGap: 6,
      text: [formatSharedValue(maxValue, weightMode), "0"],
      textStyle: { color: CHART_LABEL, fontSize: typeSize("micro") },
      inRange: {
        color: [
          alpha(KIND_COLORS.index, 0.08),
          alpha(KIND_COLORS.index, 0.3),
          alpha(KIND_COLORS.index, 0.55),
          alpha(KIND_COLORS.index, 0.8),
          alpha(KIND_COLORS.index, 1),
        ],
      },
    },
    series: [
      {
        type: "heatmap",
        animation: false,
        data,
        label: {
          show: showCellLabels,
          color: CHART_LABEL,
          fontSize: cellFontSize,
          fontWeight: 600,
          formatter: (params: { data?: MatrixCellDatum }) =>
            params.data ? cellText(params.data) : "",
        },
        itemStyle: { borderColor: VIZ_BG, borderWidth: 1 },
        emphasis: { itemStyle: { borderColor: CHART_LABEL, borderWidth: 1 } },
      },
    ],
  };
  return { option: option as Record<string, unknown>, nodes, matrix, data };
}

export function sankeySelectionFromParams(params: unknown): DrillSelection | null {
  const datum = (params as { data?: Partial<SankeyDatum & SankeyLinkDatum> } | null)?.data;
  if (!datum || !Array.isArray(datum.drillSymbols)) return null;
  return { title: datum.drillTitle ?? "", symbols: [...datum.drillSymbols] };
}

/** Matrix cell click → pair intersection; a masked diagonal cell → that node's own members. */
export function matrixSelectionFromParams(
  params: unknown,
  matrixNodes: MatrixNodeInfo[],
  graph: MarketConnectionsResponse,
): DrillSelection | null {
  const raw = params as {
    data?: Partial<MatrixCellDatum> & { value?: [number, number, number | null] };
  } | null;
  if (!raw?.data) return null;
  const datum = raw.data;
  const rowId =
    datum.rowId ??
    (typeof datum.value?.[1] === "number" ? matrixNodes[datum.value[1]]?.id : undefined);
  const colId =
    datum.colId ??
    (typeof datum.value?.[0] === "number" ? matrixNodes[datum.value[0]]?.id : undefined);
  if (!rowId || !colId) return null;
  if (!matrixNodes.some((node) => node.id === rowId) || !matrixNodes.some((node) => node.id === colId)) {
    return null;
  }
  if (datum.isDiagonal || rowId === colId) {
    const node = matrixNodes.find((entry) => entry.id === rowId);
    return {
      title: node?.label ?? rowId,
      symbols: intersectionMembers(graph, [rowId]).map((member) => member.symbol),
    };
  }
  const sharedValue =
    typeof datum.sharedValue === "number" ? datum.sharedValue : (datum.value?.[2] ?? null);
  if (!(typeof sharedValue === "number" && sharedValue > 0)) return null;
  const a = matrixNodes.find((node) => node.id === rowId);
  const b = matrixNodes.find((node) => node.id === colId);
  return {
    title: `${a?.label ?? rowId} ∩ ${b?.label ?? colId}`,
    symbols: intersectionMembers(graph, [rowId, colId]).map((member) => member.symbol),
  };
}

const SOURCE_GROUPS: { kind: ConnectionKind; id: string; label: string }[] = [
  { kind: "index", id: "indices", label: "Indices" },
  { kind: "sector", id: "sectors", label: "Sectors" },
  { kind: "theme", id: "themes", label: "Themes" },
];

export function buildConnectionsSourceTree(
  graph: MarketConnectionsResponse,
): IndiaTreeNode[] {
  const nodes = graph?.nodes ?? [];
  const groups: IndiaTreeNode[] = [];
  for (const group of SOURCE_GROUPS) {
    const children: IndiaTreeNode[] = nodes
      .filter((node) => node.kind === group.kind)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((node) => ({
        id: node.id,
        label: node.label,
        kind: node.kind,
        hint: `${node.members_count.toLocaleString("en-IN")} ${node.members_count === 1 ? "stock" : "stocks"}`,
      }));
    if (children.length > 0) {
      groups.push({ id: group.id, label: group.label, kind: "group", children });
    }
  }
  return groups;
}

export function ConnectionsView(props: VisRenderProps) {
  const universe = createMemo<ConnectionsUniverse>(() =>
    props.currency === "USD" ? "us" : "all_equity",
  );
  const [phase, setPhase] = createSignal<LoadPhase>({ status: "loading" });
  const [mode, setMode] = createSignal<"sankey" | "matrix">("sankey");
  const [chosenSourceId, setChosenSourceId] = createSignal<string | undefined>(undefined);
  const [minFlowPct, setMinFlowPct] = createSignal<string>(`${DEFAULT_CONNECTIONS_MIN_FLOW_PCT}`);
  const [drill, setDrill] = createSignal<DrillSelection | null>(null);
  const [drillSearch, setDrillSearch] = createSignal("");
  // Measured plot size feeds only builder geometry (nodeGap, cell-label gate);
  // the chart itself always flexes to fill the panel. A resize drag delivers a
  // ResizeObserver tick per frame and every tick rebuilds the full Sankey /
  // matrix option (member joins, label declutter), so only the settled size
  // feeds the builders after the first one. The first non-zero measurement is
  // applied immediately: withholding it would paint once with fallback
  // geometry and then rebuild, which is exactly the wasted render this
  // debounce exists to avoid.
  const [chartSize, setChartSizeNow] = createSignal({ width: 0, height: 0 });
  let sizeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastMeasured = { width: 0, height: 0 };
  const commitChartSize = (width: number, height: number) => {
    if (lastMeasured.width === width && lastMeasured.height === height) return;
    lastMeasured = { width, height };
    if (sizeTimer !== undefined) {
      clearTimeout(sizeTimer);
      sizeTimer = undefined;
    }
    const current = chartSize();
    if (current.width <= 0 || current.height <= 0) {
      setChartSizeNow({ width, height });
      return;
    }
    sizeTimer = setTimeout(() => {
      sizeTimer = undefined;
      setChartSizeNow({ width, height });
    }, 150);
  };
  onCleanup(() => {
    if (sizeTimer !== undefined) clearTimeout(sizeTimer);
    sizeTimer = undefined;
  });

  let disposed = false;
  let requestSeq = 0;
  let chartObserver: ResizeObserver | undefined;
  const controllers = new Set<AbortController>();

  const attachChartWrap = (el: HTMLDivElement) => {
    chartObserver?.disconnect();
    chartObserver = undefined;
    if (!el || typeof ResizeObserver === "undefined") return;
    chartObserver = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      const width = Math.round(rect?.width ?? el.clientWidth);
      const height = Math.round(rect?.height ?? el.clientHeight);
      if (width > 0 && height > 0) commitChartSize(width, height);
    });
    chartObserver.observe(el);
  };

  const load = async () => {
    const id = ++requestSeq;
    const controller = new AbortController();
    controllers.add(controller);
    setPhase({ status: "loading" });
    try {
      const data = await fetchMarketConnections({
        minShared: 1,
        universe: universe(),
        signal: controller.signal,
      });
      if (disposed || id !== requestSeq) return;
      if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
        setPhase({ status: "error", message: "Unexpected connections payload." });
      } else if (data.nodes.length === 0 || data.edges.length === 0) {
        setPhase({ status: "empty" });
      } else {
        setPhase({ status: "ready", data });
      }
    } catch (error) {
      if (disposed || id !== requestSeq || controller.signal.aborted) return;
      setPhase({
        status: "error",
        message:
          error instanceof Error && error.message ? error.message : "Could not load connections.",
      });
    } finally {
      controllers.delete(controller);
    }
  };

  createEffect(
    on(
      () => props.currency,
      () => {
        for (const controller of controllers) controller.abort();
        controllers.clear();
        void load();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
    chartObserver?.disconnect();
    chartObserver = undefined;
    for (const controller of controllers) controller.abort();
    controllers.clear();
  });

  const graph = createMemo(() => {
    const current = phase();
    return current.status === "ready" ? current.data : undefined;
  });

  const sourceTree = createMemo(() => {
    const current = graph();
    return current ? buildConnectionsSourceTree(current) : [];
  });

  const sourceId = createMemo(() => {
    const current = graph();
    if (!current) return "";
    const chosen = chosenSourceId();
    if (chosen && current.nodes.some((node) => node.id === chosen)) return chosen;
    if (current.nodes.some((node) => node.id === "NIFTY500")) return "NIFTY500";
    const firstIndex = current.nodes.find((node) => node.kind === "index");
    return firstIndex?.id ?? current.nodes[0]?.id ?? "";
  });

  // Memo-backed so the TreeSelect value getter stays a plain accessor call;
  // a conditional expression here compiles to a memo created on every read.
  const sourceIdValue = createMemo(() => (sourceId() ? [sourceId()] : []));

  const handleSourceChange = (next: string[]) => {
    const last = next[next.length - 1];
    if (!last) {
      setChosenSourceId(undefined);
      return;
    }
    if (graph()?.nodes.some((node) => node.id === last)) setChosenSourceId(last);
  };

  createEffect(() => {
    void sourceId();
    setDrill(null);
    setDrillSearch("");
  });

  const sankey = createMemo(() => {
    const current = graph();
    if (!current) return null;
    const size = chartSize();
    return buildConnectionsSankey(current, sourceId(), {
      minFlowPct: Number(minFlowPct()) || DEFAULT_CONNECTIONS_MIN_FLOW_PCT,
      plotHeight:
        size.height > 0
          ? Math.max(0, size.height - SANKEY_MARGIN_Y * 2)
          : CHART_FALLBACK_HEIGHT - SANKEY_MARGIN_Y * 2,
    });
  });

  const matrix = createMemo(() => {
    const current = graph();
    if (!current) return null;
    const size = chartSize();
    return buildConnectionsMatrix(current, {
      plotWidth: size.width > 0 ? size.width : CHART_FALLBACK_WIDTH,
      plotHeight: size.height > 0 ? size.height : CHART_FALLBACK_HEIGHT,
    });
  });

  const memberBySymbol = createMemo(() => {
    const map = new Map<string, ConnectionMember>();
    for (const node of graph()?.nodes ?? []) {
      for (const member of node.members ?? []) {
        if (member?.symbol && !map.has(member.symbol)) map.set(member.symbol, member);
      }
    }
    return map;
  });

  const drillMembers = createMemo(() => {
    const selection = drill();
    if (!selection) return [];
    const bySymbol = memberBySymbol();
    const needle = drillSearch().trim().toLowerCase();
    return sortMembersByMcap(
      selection.symbols
        .map((symbol) => bySymbol.get(symbol))
        .filter((member): member is ConnectionMember => !!member)
        .filter(
          (member) =>
            !needle ||
            member.symbol.toLowerCase().includes(needle) ||
            (member.sector ?? "").toLowerCase().includes(needle),
        ),
    );
  });
  const drillMaxMcap = createMemo(() =>
    Math.max(0, ...drillMembers().map((member) => effectiveMcap(member))),
  );

  const applyDrill = (selection: DrillSelection | null) => {
    if (!selection) return;
    setDrill(selection);
    setDrillSearch("");
  };

  const refreshButton = () => (
    <Button size="xs" data-testid="connections-refresh" onClick={() => void load()}>
      Refresh
    </Button>
  );

  const metaText = createMemo(() => {
    const current = graph();
    const stamp = current?.meta?.snapshot_as_of ?? current?.meta?.generated_at;
    return stamp ? `as of ${String(stamp).slice(0, 10)}` : "";
  });

  const kindCounts = createMemo(() => {
    const counts: Record<ConnectionKind, number> = { index: 0, sector: 0, theme: 0 };
    for (const node of matrix()?.nodes ?? []) counts[node.kind] += 1;
    return counts;
  });

  const weightMode = createMemo(() => connectionsWeightMode(graph()));
  const sankeyNote = createMemo(() =>
    weightMode() === "count"
      ? "Flow = shared members (count) between the source and each group; a member may appear in several flows; US market cap not in ₹Cr. Click a node or flow for members."
      : weightMode() === "usd"
        ? "Flow = shared market cap (USD B) between the source and each group; a member may appear in several flows. Click a node or flow for members."
        : "Flow = shared market cap (₹Cr) between the source and each group; a member may appear in several flows. Click a node or flow for members.",
  );
  const matrixNote = createMemo(() =>
    weightMode() === "count"
      ? "Cell = shared members (count) between the pair; tooltip % is of the smaller node's total; US market cap not in ₹Cr. Click a cell for members."
      : weightMode() === "usd"
        ? "Cell = shared market cap (USD B) between the pair; tooltip % is of the smaller node's total. Click a cell for members."
        : "Cell = shared market cap (₹Cr) between the pair; tooltip % is of the smaller node's total. Click a cell for members.",
  );

  const filterScopeNote = () => (
    <Show when={props.hasActiveFilters}>
      <Text span size="xs" c={CHART_MUTED} className="flex-shrink-0 px-2 pb-1" data-testid="connections-filter-scope-note">
        Whole-market graph — left filters don't apply.
      </Text>
    </Show>
  );

  return (
    <Box
      className="flex-1 min-w-0 min-h-0 flex flex-col"
      style={{ "background-color": VIZ_BG, color: CHART_LABEL }}
      data-testid="connections-view"
    >
        <ToolbarRow
          gap={8}
          wrap
          className="flex-shrink-0 border-b px-2 py-1"
          style={{ "border-color": CHART_GRID }}
          data-testid="connections-toolbar"
        >
          <Text span size="xs" fw={600} c={CHART_LABEL}>
            Connections
          </Text>
          <SegmentedControl
            size="xs"
            value={mode()}
            onChange={(value) => setMode(value === "matrix" ? "matrix" : "sankey")}
            data={[
              { value: "sankey", label: "Sankey" },
              { value: "matrix", label: "Matrix" },
            ]}
            data-testid="connections-mode"
            aria-label="Connections chart type"
          />
          <Show when={mode() === "sankey" && graph()}>
            <Box className="w-52 shrink-0">
              <TreeSelect
                tree={sourceTree()}
                value={sourceIdValue()}
                onChange={handleSourceChange}
                placeholder="Source category"
                testId="connections-source"
                maxChips={1}
              />
            </Box>
          </Show>
          <Show when={mode() === "sankey" && graph()}>
            <SegmentedControl
              size="xs"
              value={minFlowPct()}
              onChange={(value) => setMinFlowPct(value)}
              data={CONNECTIONS_MIN_FLOW_PCT_OPTIONS.map((pct) => ({
                value: `${pct}`,
                label: `≥${pct}%`,
              }))}
              data-testid="connections-min-flow"
              aria-label="Minimum flow as a share of the source total"
            />
          </Show>
          <Box className="flex-1 min-w-0" />
          <Show when={metaText()}>
            <Text span size="xs" c={CHART_MUTED} data-testid="connections-meta">
              {metaText()}
            </Text>
          </Show>
          {refreshButton()}
        </ToolbarRow>

        <Show when={mode() === "matrix" && graph()}>
          <Box
            className="flex flex-shrink-0 flex-wrap items-center gap-2 px-2 py-1"
            data-testid="connections-kind-legend"
          >
            <For each={(Object.keys(KIND_LABELS) as ConnectionKind[]).filter((kind) => kindCounts()[kind] > 0)}>
              {(kind) => (
                <span className="inline-flex items-center gap-1">
                  <span
                    aria-hidden="true"
                    className="inline-block h-2 w-2 rounded-sm"
                    style={{ "background-color": KIND_COLORS[kind] }}
                  />
                  <Text span size="xs" c={CHART_LABEL}>
                    {KIND_LABELS[kind]} ({kindCounts()[kind]})
                  </Text>
                </span>
              )}
            </For>
          </Box>
        </Show>

        <Switch
          fallback={
            <Show when={graph() && sankey()}>
              <Box className="flex-1 min-w-0 min-h-0 flex flex-col">
                <div
                  ref={attachChartWrap}
                  className="flex flex-1 min-h-0 w-full min-w-0 flex-col"
                  data-testid="connections-chart-wrap"
                >
                  <Show
                    when={mode() === "sankey"}
                    fallback={
                      <Show when={matrix()}>
                        {(matrixResult) => (
                          <>
                            <EChart
                              option={matrixResult().option}
                              onEvents={{
                                click: (params: unknown) => {
                                  const current = graph();
                                  if (current) applyDrill(matrixSelectionFromParams(params, matrixResult().nodes, current));
                                },
                              }}
                              data-testid="connections-matrix"
                              class="flex-1 min-h-0"
                              style={{
                                height: "100%",
                                flex: "1 1 0%",
                                width: "100%",
                              }}
                            />
                            <Text span size="xs" c={CHART_MUTED} className="flex-shrink-0 px-2 pb-1" data-testid="connections-matrix-note">
                              {matrixNote()}
                            </Text>
                            {filterScopeNote()}
                          </>
                        )}
                      </Show>
                    }
                  >
                    <>
                      <div
                        className="flex-1 min-h-0 w-full min-w-0"
                        data-testid="connections-sankey-wrap"
                      >
                        <EChart
                          option={sankey()!.option}
                          onEvents={{
                            click: (params: unknown) => applyDrill(sankeySelectionFromParams(params)),
                          }}
                          data-testid="connections-sankey"
                          class="h-full flex-1 min-h-0"
                          style={{
                            height: "100%",
                            flex: "1 1 0%",
                            width: "100%",
                          }}
                        />
                      </div>
                      <Text span size="xs" c={CHART_MUTED} className="flex-shrink-0 px-2 pb-1" data-testid="connections-sankey-note">
                        {sankeyNote()}
                      </Text>
                      {filterScopeNote()}
                    </>
                  </Show>
                </div>

                <Show when={drill()}>
                  <Box
                    className="flex-shrink-0 border-t px-2 py-2"
                    style={{ "border-color": CHART_GRID, "background-color": VIZ_PANEL }}
                    data-testid="connections-drill"
                  >
                    <ToolbarRow gap={8} wrap className="min-w-0" data-testid="connections-drill-toolbar">
                      <Text span size="xs" fw={600} c={CHART_LABEL} data-testid="connections-drill-title">
                        {drill()!.title}
                      </Text>
                      <Text span size="xs" c={CHART_MUTED} data-testid="connections-drill-count">
                        {drill()!.symbols.length} symbols
                      </Text>
                      <TextInput
                        size="xs"
                        h={24}
                        w={150}
                        placeholder="Filter members…"
                        value={drillSearch()}
                        onChange={(value) => setDrillSearch(value)}
                        aria-label="Filter drill members"
                        data-testid="connections-drill-search"
                      />
                      <Box className="flex-1 min-w-0" />
                      <Text span size="xs" c={CHART_MUTED} data-testid="connections-drill-cap-note">
                        {drillMembers().length > DRILL_CAP
                          ? `Showing first ${DRILL_CAP} of ${drillMembers().length}`
                          : `${drillMembers().length} shown`}
                      </Text>
                      <Button
                        size="xs"
                        data-testid="connections-drill-clear"
                        onClick={() => {
                          setDrill(null);
                          setDrillSearch("");
                        }}
                      >
                        Clear
                      </Button>
                    </ToolbarRow>
                    <Box
                      className="mt-1 max-h-60 overflow-auto pr-1"
                      role="region"
                      aria-label="Connection members"
                      tabIndex={0}
                      data-testid="connections-drill-list"
                    >
                      <Show
                        when={drillMembers().length > 0}
                        fallback={
                          <Text span size="xs" c={CHART_MUTED} data-testid="connections-drill-empty">
                            No members match.
                          </Text>
                        }
                      >
                        <For each={drillMembers().slice(0, DRILL_CAP)}>
                          {(member) => {
                            const barWidth = () => {
                              const max = drillMaxMcap();
                              return max > 0 ? Math.max(2, (effectiveMcap(member) / max) * 100) : 0;
                            };
                            const rowContent = (
                              <>
                                <Text span size="xs" fw={600} c={CHART_LABEL} className="w-28 flex-shrink-0 truncate">
                                  {member.symbol}
                                </Text>
                                <Text span size="xs" c={CHART_MUTED} className="w-40 flex-shrink-0 truncate">
                                  {member.sector ?? "—"}
                                </Text>
                                <Box className="flex-1 min-w-0">
                                  <Box
                                    className="h-2 rounded-fin"
                                    style={{
                                      width: `${barWidth()}%`,
                                      "background-color": KIND_COLORS.index,
                                    }}
                                  />
                                </Box>
                                <Text span size="xs" c={CHART_LABEL} className="flex-shrink-0 font-mono tabular-nums">
                                  {formatMemberMcap(member)}
                                </Text>
                              </>
                            );
                            return props.onSymbolClick ? (
                              <button
                                type="button"
                                className="flex w-full items-center gap-2 rounded-fin px-1 py-0.5 text-left hover:bg-fin-surface-alt focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
                                data-testid="connections-drill-row"
                                data-symbol={member.symbol}
                                title={member.symbol}
                                onClick={() => props.onSymbolClick?.(member.symbol)}
                              >
                                {rowContent}
                              </button>
                            ) : (
                              <Box
                                className="flex w-full items-center gap-2 px-1 py-0.5"
                                data-testid="connections-drill-row"
                                data-symbol={member.symbol}
                              >
                                {rowContent}
                              </Box>
                            );
                          }}
                        </For>
                      </Show>
                    </Box>
                  </Box>
                </Show>
              </Box>
            </Show>
          }
        >
          <Match when={phase().status === "loading"}>
            <Box
              className="flex flex-1 min-w-0 min-h-0 flex-col gap-2 p-2"
              style={{ "background-color": VIZ_PANEL }}
              data-testid="connections-loading"
              role="status"
              aria-label="Loading connections"
            >
              <For each={[0, 1, 2, 3]}>
                {() => <Skeleton h={96} visible data-testid="connections-skeleton" />}
              </For>
            </Box>
          </Match>
          <Match when={phase().status === "error"}>
            <Box className="flex flex-1 flex-col items-center justify-center gap-3 p-4" data-testid="connections-error">
              <EmptyState
                kind="failed"
                title="Could not load connections"
                description={(phase() as Extract<LoadPhase, { status: "error" }>).message}
                action={
                  <Button size="xs" data-testid="connections-retry" onClick={() => void load()}>
                    Retry
                  </Button>
                }
              />
            </Box>
          </Match>
          <Match when={phase().status === "empty"}>
            <Box className="flex flex-1 items-center justify-center p-4" data-testid="connections-empty">
              <EmptyState
                kind="no-data"
                title="No connections data"
                description="No overlapping groups were found in the current snapshot."
              />
            </Box>
          </Match>
        </Switch>
    </Box>
  );
}
