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
} from "@/ui";
import {
  VIZ_BG,
  VIZ_CATEGORICAL,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
} from "@/ui/palette";
import { EChart } from "@/components/common/EChart";
import { TreeSelect } from "@/components/common/TreeSelect";
import type { IndiaTreeNode } from "@/config/indianMarketTree";
import { EmptyState } from "@/components/common/states";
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
  index: VIZ_CATEGORICAL[0]!,
  sector: VIZ_CATEGORICAL[3]!,
  theme: VIZ_CATEGORICAL[6]!,
};
export const KIND_LABELS: Record<ConnectionKind, string> = {
  index: "Index",
  sector: "Sector",
  theme: "Theme",
};

const SANKEY_TOP = 12;
const SANKEY_MARGIN_Y = 16;
const SANKEY_MIN_BAR = 6;
const CHART_HEIGHT = 380;
const CHORD_PLACEHOLDER = 440;
const DRILL_CAP = 200;

export function sankeySideMargin(labels: readonly string[], minMargin = 160): number {
  const longest = labels.reduce((max, label) => Math.max(max, label?.length ?? 0), 0);
  return Math.min(300, Math.max(minMargin, Math.ceil(longest * 7) + 24));
}

export function sankeyNodeGap(plotHeight: number, maxColumnNodes: number): number {
  const nodes = Math.max(1, Math.floor(maxColumnNodes) || 1);
  const height =
    Number.isFinite(plotHeight) && plotHeight > 0 ? plotHeight : CHART_HEIGHT - SANKEY_MARGIN_Y * 2;
  return Math.min(16, Math.max(6, Math.floor((height - nodes * SANKEY_MIN_BAR) / nodes)));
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
  itemStyle: { color: string };
  drillTitle: string;
  drillSymbols: string[];
}

interface SankeyLinkDatum {
  source: string;
  target: string;
  value: number;
  drillTitle: string;
  drillSymbols: string[];
  lineStyle: { color: string; opacity: number };
}

export interface ConnectionsSankey {
  option: Record<string, unknown>;
  nodes: SankeyDatum[];
  links: SankeyLinkDatum[];
  source: ConnectionNode | null;
}

export function buildConnectionsSankey(
  graph: MarketConnectionsResponse,
  sourceId: string,
  plotHeight: number = CHART_HEIGHT - SANKEY_MARGIN_Y * 2,
): ConnectionsSankey {
  const nodesIn = graph?.nodes ?? [];
  const byId = new Map(nodesIn.map((node) => [node.id, node] as const));
  const source = byId.get(sourceId) ?? nodesIn[0] ?? null;
  if (!source) {
    return { option: { series: [{ type: "sankey", data: [], links: [] }] }, nodes: [], links: [], source: null };
  }
  const sourceMembers = dedupeMembers(source.members);
  const sourceBySymbol = new Map(sourceMembers.map((m) => [m.symbol, m] as const));
  const symbolsOf = (node: ConnectionNode) =>
    new Set(dedupeMembers(node.members).map((m) => m.symbol));

  const intersectionWeight = (node: ConnectionNode): number => {
    const symbols = symbolsOf(node);
    let total = 0;
    for (const member of sourceMembers) {
      if (symbols.has(member.symbol)) total += memberWeight(member);
    }
    return total;
  };

  const sectorSource = source.kind === "sector";
  const topByIntersection = (candidates: ConnectionNode[], cap: number): Set<string> =>
    new Set(
      [...candidates]
        .map((node) => ({ id: node.id, score: intersectionWeight(node) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, cap)
        .map((entry) => entry.id),
    );

  const midIndexIds = sectorSource
    ? topByIntersection(nodesIn.filter((node) => node.kind === "index"), SANKEY_TOP)
    : new Set<string>();
  const rightKindOk = (node: ConnectionNode) =>
    node.id !== source.id && (sectorSource ? node.kind === "theme" : node.kind !== "sector");
  const rightIds = topByIntersection(nodesIn.filter(rightKindOk), SANKEY_TOP);

  const containing = (symbol: string, ids: Set<string>) =>
    nodesIn.filter((node) => ids.has(node.id) && symbolsOf(node).has(symbol));

  const SRC = `src:${source.id}`;
  const datumByName = new Map<string, SankeyDatum>();
  const addNode = (datum: SankeyDatum) => {
    const existing = datumByName.get(datum.name);
    if (!existing) datumByName.set(datum.name, datum);
    else {
      for (const symbol of datum.drillSymbols) {
        if (!existing.drillSymbols.includes(symbol)) existing.drillSymbols.push(symbol);
      }
    }
    return datumByName.get(datum.name)!;
  };
  addNode({
    name: SRC,
    displayLabel: source.label,
    nodeId: source.id,
    itemStyle: { color: KIND_COLORS[source.kind] },
    drillTitle: source.label,
    drillSymbols: sourceMembers.map((m) => m.symbol),
  });

  const linkByKey = new Map<string, SankeyLinkDatum>();
  const addLink = (from: string, to: string, value: number, title: string, symbol: string) => {
    if (!(value > 0)) return;
    const key = `${from}->${to}`;
    const existing = linkByKey.get(key);
    if (existing) {
      existing.value += value;
      if (!existing.drillSymbols.includes(symbol)) existing.drillSymbols.push(symbol);
    } else {
      linkByKey.set(key, {
        source: from,
        target: to,
        value,
        drillTitle: title,
        drillSymbols: [symbol],
        lineStyle: { color: KIND_COLORS[source.kind], opacity: 0.35 },
      });
    }
  };

  for (const member of sourceMembers) {
    const weight = memberWeight(member);
    let mids: { name: string; label: string; nodeId: string | null; kind: ConnectionKind }[];
    if (!sectorSource) {
      const sectorName = member.sector?.trim() || "Unknown sector";
      const sectorNode = nodesIn.find((node) => node.kind === "sector" && node.label === sectorName);
      mids = [
        {
          name: `mid:sector:${sectorName}`,
          label: sectorName,
          nodeId: sectorNode?.id ?? null,
          kind: "sector",
        },
      ];
    } else {
      const indexes = containing(
        member.symbol,
        new Set(nodesIn.filter((node) => node.kind === "index").map((node) => node.id)),
      ).filter((node) => midIndexIds.has(node.id));
      mids =
        indexes.length > 0
          ? indexes.map((node) => ({
              name: `mid:${node.id}`,
              label: node.label,
              nodeId: node.id,
              kind: node.kind,
            }))
          : [
              {
                name: "mid:other",
                label: "Other indices",
                nodeId: null,
                kind: "index" as ConnectionKind,
              },
            ];
    }

    const rights = containing(member.symbol, rightIds);
    const rightTargets: { name: string; label: string; nodeId: string | null; kind: ConnectionKind }[] =
      rights.length > 0
        ? rights.map((node) => ({
            name: `rgt:${node.id}`,
            label: node.label,
            nodeId: node.id,
            kind: node.kind,
          }))
        : [{ name: "rgt:other", label: "Other groups", nodeId: null, kind: source.kind }];

    for (const mid of mids) {
      addNode({
        name: mid.name,
        displayLabel: mid.label,
        nodeId: mid.nodeId,
        itemStyle: { color: KIND_COLORS[mid.kind] },
        drillTitle: `${source.label} ∩ ${mid.label}`,
        drillSymbols: [member.symbol],
      });
      addLink(SRC, mid.name, weight / mids.length, `${source.label} ∩ ${mid.label}`, member.symbol);
      for (const right of rightTargets) {
        addNode({
          name: right.name,
          displayLabel: right.label,
          nodeId: right.nodeId,
          itemStyle: { color: KIND_COLORS[right.kind] },
          drillTitle: `${source.label} ∩ ${right.label}`,
          drillSymbols: [member.symbol],
        });
        addLink(
          mid.name,
          right.name,
          weight / (mids.length * rightTargets.length),
          `${source.label} ∩ ${mid.label} ∩ ${right.label}`,
          member.symbol,
        );
      }
    }
  }

  const nodes = [...datumByName.values()].map((datum) => ({
    ...datum,
    drillSymbols: [...datum.drillSymbols].sort((a, b) => {
      const diff = effectiveMcap(sourceBySymbol.get(b)) - effectiveMcap(sourceBySymbol.get(a));
      return diff !== 0 ? diff : a.localeCompare(b);
    }),
  }));
  const links = [...linkByKey.values()];
  const columnCount = (prefix: string) =>
    nodes.filter((node) => node.name.startsWith(prefix)).length;
  const left = sankeySideMargin(
    nodes.filter((node) => node.name === SRC).map((node) => node.displayLabel),
    120,
  );
  const right = sankeySideMargin(
    nodes.filter((node) => node.name.startsWith("rgt:")).map((node) => node.displayLabel),
  );
  const nodeGap = sankeyNodeGap(
    plotHeight,
    Math.max(1, columnCount("mid:"), columnCount("rgt:")),
  );
  const weightMode = connectionsWeightMode(graph);
  const option = {
    tooltip: {
      trigger: "item",
      formatter: (params: { data?: { drillTitle?: string; value?: number }; value?: number }) => {
        const datum = params.data;
        const title = datum?.drillTitle ?? "";
        const value = datum?.value ?? params.value;
        if (!title || typeof value !== "number") return title;
        if (weightMode === "usd") return `${title}<br/>shared mcap ${formatMcapUsdB(value)}`;
        if (weightMode === "count") return `${title}<br/>shared members ${value}`;
        return `${title}<br/>shared mcap ${formatMcapCr(value)}`;
      },
    },
    series: [
      {
        type: "sankey",
        // Host resizes synchronously after the lazy first paint; animated labels then truncate permanently.
        animation: false,
        left,
        right,
        top: SANKEY_MARGIN_Y,
        bottom: SANKEY_MARGIN_Y,
        nodeWidth: 14,
        nodeGap,
        draggable: false,
        emphasis: { focus: "adjacency" },
        label: {
          show: true,
          color: VIZ_TEXT,
          formatter: (params: { data?: { displayLabel?: string }; name?: string }) =>
            params.data?.displayLabel ?? params.name ?? "",
        },
        labelLayout: { hideOverlap: true },
        lineStyle: { color: "source", opacity: 0.35, curveness: 0.5 },
        itemStyle: { borderWidth: 0, borderRadius: 2 },
        data: nodes,
        links,
      },
    ],
  };
  return { option: option as Record<string, unknown>, nodes, links, source };
}

export type ChordTop = 20 | 40 | "all";

export interface ChordNodeInfo {
  id: string;
  label: string;
  kind: ConnectionKind;
  score: number;
}

export interface ConnectionsChord {
  option: Record<string, unknown>;
  nodes: ChordNodeInfo[];
  matrix: number[][];
}

export function chordNodeScores(graph: MarketConnectionsResponse): Map<string, number> {
  const scores = new Map<string, number>();
  for (const edge of graph?.edges ?? []) {
    const value = edgeWeight(edge);
    if (!(value > 0)) continue;
    scores.set(edge.source, (scores.get(edge.source) ?? 0) + value);
    scores.set(edge.target, (scores.get(edge.target) ?? 0) + value);
  }
  return scores;
}

export function buildConnectionsChord(
  graph: MarketConnectionsResponse,
  top: ChordTop,
): ConnectionsChord {
  const byId = new Map((graph?.nodes ?? []).map((node) => [node.id, node] as const));
  const scores = chordNodeScores(graph);
  const ranked = [...scores.entries()]
    .filter(([id]) => byId.has(id))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id, score]) => {
      const node = byId.get(id)!;
      return { id, label: node.label, kind: node.kind, score };
    });
  const nodes = top === "all" ? ranked : ranked.slice(0, top);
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
  // ECharts chord consumes a node/edge graph (`data` + `edges`), not a
  // matrix: with no edges its layout returns early and nothing is drawn.
  // Build edges from the matrix's upper triangle; node `id`s are the graph
  // keys so duplicate labels cannot collapse two nodes into one.
  const edges: { source: string; target: string; value: number }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const value = matrix[i]?.[j] ?? 0;
      if (value > 0) edges.push({ source: nodes[i]!.id, target: nodes[j]!.id, value });
    }
  }
  const labelById = new Map(nodes.map((node) => [node.id, node.label] as const));
  const option = {
    tooltip: {
      formatter: (params: {
        data?: {
          label?: string;
          kind?: ConnectionKind;
          source?: string | number;
          target?: string | number;
        };
        name?: string;
      }) => {
        const datum = params.data;
        if (datum?.source !== undefined && datum?.target !== undefined) {
          const sourceLabel = labelById.get(String(datum.source)) ?? String(datum.source);
          const targetLabel = labelById.get(String(datum.target)) ?? String(datum.target);
          return `${sourceLabel} ∩ ${targetLabel}`;
        }
        if (datum?.label) return `${datum.label} (${KIND_LABELS[datum.kind ?? "index"]})`;
        return params.name ?? "";
      },
    },
    series: [
      {
        type: "chord",
        radius: ["52%", "68%"],
        center: ["50%", "50%"],
        edges,
        data: nodes.map((node) => ({
          id: node.id,
          name: node.label,
          label: node.label,
          kind: node.kind,
          nodeId: node.id,
          itemStyle: { color: KIND_COLORS[node.kind] },
        })),
        label: { show: true, color: VIZ_TEXT },
      },
    ],
  };
  return { option: option as Record<string, unknown>, nodes, matrix };
}

export function sankeySelectionFromParams(params: unknown): DrillSelection | null {
  const datum = (params as { data?: Partial<SankeyDatum & SankeyLinkDatum> } | null)?.data;
  if (!datum || !Array.isArray(datum.drillSymbols)) return null;
  return { title: datum.drillTitle ?? "", symbols: [...datum.drillSymbols] };
}

export function chordSelectionFromParams(
  params: unknown,
  chordNodes: ChordNodeInfo[],
  graph: MarketConnectionsResponse,
): DrillSelection | null {
  const raw = params as {
    data?: { name?: string; label?: string; nodeId?: string; source?: unknown; target?: unknown };
    name?: string;
  } | null;
  if (!raw) return null;
  const datum = raw.data ?? {};
  const resolveId = (value: unknown): string | null => {
    if (typeof value === "number") return chordNodes[value]?.id ?? null;
    if (typeof value === "string") {
      const byLabel = chordNodes.find((node) => node.label === value);
      if (byLabel) return byLabel.id;
      return chordNodes.some((node) => node.id === value) ? value : null;
    }
    return null;
  };
  const from = resolveId(datum.source);
  const to = resolveId(datum.target);
  if (from && to && from !== to) {
    const a = chordNodes.find((node) => node.id === from);
    const b = chordNodes.find((node) => node.id === to);
    return {
      title: `${a?.label ?? from} ∩ ${b?.label ?? to}`,
      symbols: intersectionMembers(graph, [from, to]).map((member) => member.symbol),
    };
  }
  const self = datum.nodeId && chordNodes.some((node) => node.id === datum.nodeId)
    ? datum.nodeId
    : resolveId(datum.label ?? datum.name ?? raw.name);
  if (!self) return null;
  const node = chordNodes.find((entry) => entry.id === self);
  return {
    title: node?.label ?? self,
    symbols: intersectionMembers(graph, [self]).map((member) => member.symbol),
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
  const [mode, setMode] = createSignal<"sankey" | "chord">("sankey");
  const [chosenSourceId, setChosenSourceId] = createSignal<string | undefined>(undefined);
  const [chordTop, setChordTop] = createSignal<string>("20");
  const [drill, setDrill] = createSignal<DrillSelection | null>(null);
  const [drillSearch, setDrillSearch] = createSignal("");
  const [sankeyHeight, setSankeyHeight] = createSignal(CHART_HEIGHT);

  let disposed = false;
  let requestSeq = 0;
  let sankeyObserver: ResizeObserver | undefined;
  const controllers = new Set<AbortController>();

  const attachSankeyWrap = (el: HTMLDivElement) => {
    sankeyObserver?.disconnect();
    sankeyObserver = undefined;
    if (!el || typeof ResizeObserver === "undefined") return;
    sankeyObserver = new ResizeObserver((entries) => {
      const height = entries[entries.length - 1]?.contentRect.height ?? el.clientHeight;
      if (height > 0) setSankeyHeight(Math.max(CHART_HEIGHT, Math.round(height / 40) * 40));
    });
    sankeyObserver.observe(el);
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
    sankeyObserver?.disconnect();
    sankeyObserver = undefined;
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
    return current
      ? buildConnectionsSankey(
          current,
          sourceId(),
          Math.max(0, sankeyHeight() - SANKEY_MARGIN_Y * 2),
        )
      : null;
  });

  const chord = createMemo(() => {
    const current = graph();
    if (!current) return null;
    const top = chordTop();
    return buildConnectionsChord(current, top === "all" ? "all" : top === "40" ? 40 : 20);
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
    for (const node of chord()?.nodes ?? []) counts[node.kind] += 1;
    return counts;
  });

  const weightMode = createMemo(() => connectionsWeightMode(graph()));
  const sankeyNote = createMemo(() =>
    weightMode() === "count"
      ? "Flow = shared members (count); US market cap not in ₹Cr. Click a node or flow for members."
      : weightMode() === "usd"
        ? "Flow = shared market cap (USD B); members split across overlapping groups. Click a node or flow for members."
        : "Flow = shared market cap (₹Cr); members split across overlapping groups. Click a node or flow for members.",
  );
  const chordNote = createMemo(() =>
    weightMode() === "count"
      ? "Ribbon width = shared members (count); US market cap not in ₹Cr. Click a segment or ribbon for members."
      : weightMode() === "usd"
        ? "Ribbon width = shared market cap (USD B). Click a segment or ribbon for members."
        : "Ribbon width = shared market cap (₹Cr). Click a segment or ribbon for members.",
  );

  return (
    <Box
      className="flex-1 min-w-0 min-h-0 flex flex-col"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
      data-testid="connections-view"
    >
        <ToolbarRow
          gap={8}
          wrap
          className="flex-shrink-0 border-b px-2 py-1"
          style={{ "border-color": VIZ_GRID }}
          data-testid="connections-toolbar"
        >
          <Text span size="xs" fw={600} c={VIZ_TEXT}>
            Connections
          </Text>
          <SegmentedControl
            size="xs"
            value={mode()}
            onChange={(value) => setMode(value === "chord" ? "chord" : "sankey")}
            data={[
              { value: "sankey", label: "Sankey" },
              { value: "chord", label: "Chord" },
            ]}
            data-testid="connections-mode"
            aria-label="Connections chart type"
          />
          <Show when={graph()}>
            <Box className="w-52 shrink-0">
              <TreeSelect
                tree={sourceTree()}
                value={sourceId() ? [sourceId()] : []}
                onChange={handleSourceChange}
                placeholder="Source category"
                testId="connections-source"
                maxChips={1}
              />
            </Box>
          </Show>
          <Show when={mode() === "chord" && graph()}>
            <SegmentedControl
              size="xs"
              value={chordTop()}
              onChange={(value) => setChordTop(value)}
              data={[
                { value: "20", label: "Top 20" },
                { value: "40", label: "Top 40" },
                { value: "all", label: "All" },
              ]}
              data-testid="connections-chord-top"
              aria-label="Chord group count"
            />
          </Show>
          <Box className="flex-1 min-w-0" />
          <Show when={metaText()}>
            <Text span size="xs" c={VIZ_MUTED} data-testid="connections-meta">
              {metaText()}
            </Text>
          </Show>
          {refreshButton()}
        </ToolbarRow>

        <Show when={mode() === "chord" && graph()}>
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
                  <Text span size="xs" c={VIZ_MUTED}>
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
                <Show
                  when={mode() === "sankey"}
                  fallback={
                    <Show when={chord()}>
                      {(chordResult) => (
                        <>
                          <EChart
                            option={chordResult().option}
                            onEvents={{
                              click: (params: unknown) => {
                                const current = graph();
                                if (current) applyDrill(chordSelectionFromParams(params, chordResult().nodes, current));
                              },
                            }}
                            data-testid="connections-chord"
                            class="flex-1 min-h-[440px]"
                            style={{
                              height: "100%",
                              flex: "1 1 0%",
                              width: "100%",
                              "min-height": `${CHORD_PLACEHOLDER}px`,
                            }}
                          />
                          <Text span size="xs" c={VIZ_MUTED} className="flex-shrink-0 px-2 pb-1" data-testid="connections-chord-note">
                            {chordNote()}
                          </Text>
                          <Show when={props.hasActiveFilters}>
                            <Text span size="xs" c={VIZ_MUTED} className="flex-shrink-0 px-2 pb-1" data-testid="connections-filter-scope-note">
                              Whole-market graph — left filters don't apply.
                            </Text>
                          </Show>
                        </>
                      )}
                    </Show>
                  }
                >
                  <>
                    <div
                      ref={attachSankeyWrap}
                      className="flex-1 min-h-[380px] w-full min-w-0"
                      data-testid="connections-sankey-wrap"
                    >
                      <EChart
                        option={sankey()!.option}
                        onEvents={{
                          click: (params: unknown) => applyDrill(sankeySelectionFromParams(params)),
                        }}
                        data-testid="connections-sankey"
                        class="h-full flex-1 min-h-[380px]"
                        style={{
                          height: "100%",
                          flex: "1 1 0%",
                          width: "100%",
                          "min-height": `${CHART_HEIGHT}px`,
                        }}
                      />
                    </div>
                    <Text span size="xs" c={VIZ_MUTED} className="flex-shrink-0 px-2 pb-1" data-testid="connections-sankey-note">
                      {sankeyNote()}
                    </Text>
                    <Show when={props.hasActiveFilters}>
                      <Text span size="xs" c={VIZ_MUTED} className="flex-shrink-0 px-2 pb-1" data-testid="connections-filter-scope-note">
                        Whole-market graph — left filters don't apply.
                      </Text>
                    </Show>
                  </>
                </Show>

                <Show when={drill()}>
                  <Box
                    className="flex-shrink-0 border-t px-2 py-2"
                    style={{ "border-color": VIZ_GRID, "background-color": VIZ_PANEL }}
                    data-testid="connections-drill"
                  >
                    <ToolbarRow gap={8} wrap className="min-w-0" data-testid="connections-drill-toolbar">
                      <Text span size="xs" fw={600} c={VIZ_TEXT} data-testid="connections-drill-title">
                        {drill()!.title}
                      </Text>
                      <Text span size="xs" c={VIZ_MUTED} data-testid="connections-drill-count">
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
                      <Text span size="xs" c={VIZ_MUTED} data-testid="connections-drill-cap-note">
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
                          <Text span size="xs" c={VIZ_MUTED} data-testid="connections-drill-empty">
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
                                <Text span size="xs" fw={600} c={VIZ_TEXT} className="w-28 flex-shrink-0 truncate">
                                  {member.symbol}
                                </Text>
                                <Text span size="xs" c={VIZ_MUTED} className="w-40 flex-shrink-0 truncate">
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
                                <Text span size="xs" c={VIZ_TEXT} className="flex-shrink-0 font-mono tabular-nums">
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
                {() => <Skeleton h={CHART_HEIGHT / 4} visible data-testid="connections-skeleton" />}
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
