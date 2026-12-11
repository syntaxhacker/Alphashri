import { For, Show, createMemo } from "solid-js";
import { alpha, TEXT } from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import type {
  SectorHistoryPersistenceBand,
  SectorHistoryPersistenceBandTransition,
  SectorHistorySeries,
} from "../../../../types/sectorHistory";
import { EChart } from "../../../common/EChart";
import { CHART_TOP3, RANK_STOPS } from "./chartPalette";
import { baseOption, tooltipStyle } from "./core/chartBase";
import { escapeHtml } from "./shared";

const LABEL_FONT = typeSize("micro");

/** Fixed height requested by the panel layout; the Sankey itself is responsive. */
export const TRANSITION_CHART_HEIGHT = 340;

export const TRANSITION_ARIA_DESCRIPTION =
  "Rank transitions between consecutive months, aggregated across the selected lookback. " +
  "The left column groups the earlier month's rank band and the right column the following " +
  "month's. Link thickness is the number of monthly moves between those bands.";

/** Backend band definition (`persistence.bands`): frontend never derives bands from ranks. */
export type RankBandDefinition = SectorHistoryPersistenceBand;

/** Backend band flow (`persistence.band_transitions`): counts are pre-aggregated server-side. */
export type BandTransitionCount = SectorHistoryPersistenceBandTransition;

const BAND_FILLS = [
  CHART_TOP3,
  RANK_STOPS[2],
  RANK_STOPS[3],
  RANK_STOPS[1],
  RANK_STOPS[4],
  RANK_STOPS[5],
  RANK_STOPS[6],
];

export interface RankTransitionSankeyProps {
  /** Backend bands; absent means no flows to show (never recomputed from ranks). */
  bands?: readonly RankBandDefinition[];
  /** Backend pre-aggregated band flows. */
  bandTransitions?: readonly BandTransitionCount[];
  /** Backend `transition_n`; shown on the option as-is when present. */
  transitionN?: number;
  /**
   * Accepted for existing call-site compatibility (stories/fixtures) but ignored:
   * flows come solely from `bands`/`bandTransitions`.
   */
  months?: string[];
  series?: SectorHistorySeries[];
  topN?: number;
  /** Lookback in years; labels the aggregate window when present. */
  years?: number;
  /** Host panels can suppress the internal title when they render their own header. */
  showHeader?: boolean;
}

export interface TransitionBand {
  id: string;
  label: string;
  fill: string;
  minRank: number;
  maxRank: number;
}
export interface TransitionSankeyNode {
  name: string;
  displayName: string;
  side: "now" | "next";
  band: string;
  itemStyle: { color: string };
  label: { color: string; position: "left" | "right" };
}

export interface TransitionSankeyLink {
  source: string;
  target: string;
  value: number;
  sourceBand: string;
  targetBand: string;
  sourceFill: string;
  lineStyle: { color: string; opacity: number };
}

export interface TransitionSankeyOption extends Record<string, unknown> {
  hasData: boolean;
  bands: TransitionBand[];
  nodes: TransitionSankeyNode[];
  links: TransitionSankeyLink[];
  transitions: number;
  bandLinkCount: number;
}

export interface TransitionSankeyInput {
  bands?: readonly RankBandDefinition[];
  bandTransitions?: readonly BandTransitionCount[];
  transitionN?: number;
  /** Ignored (see RankTransitionSankeyProps); kept so legacy fixtures type-check. */
  months?: string[];
  series?: SectorHistorySeries[];
  topN?: number;
}

export interface TransitionTooltipParam {
  dataType?: string;
  name?: string;
  data?: {
    source?: string;
    target?: string;
    value?: number | string;
    sourceBand?: string;
    targetBand?: string;
  };
  source?: string;
  target?: string;
  value?: number | string;
}

function labelFromNode(name: string | undefined): string {
  if (!name) return "";
  return name.replace(/ · (now|next)$/, "");
}

function nodeName(band: TransitionBand, side: "now" | "next"): string {
  return `${band.label} · ${side}`;
}

/** Edge tooltip: `Top 3 → Mid 4–6 · 7 moves`. */
export function formatTransitionTooltip(
  params: TransitionTooltipParam | TransitionTooltipParam[],
): string {
  const list = Array.isArray(params) ? params : [params];
  const item = list.find((entry) => entry.data?.source || entry.source) ?? list[0];
  if (!item) return "";
  const payload = item.data ?? item;
  const source = payload.source;
  const target = payload.target;
  if (!source || !target) {
    return item.name ? escapeHtml(labelFromNode(item.name)) : "";
  }
  const value = Number(payload.value);
  const moves = Number.isFinite(value) ? Math.round(value) : 0;
  return `${escapeHtml(labelFromNode(source))} → ${escapeHtml(
    labelFromNode(target),
  )} · ${moves} moves`;
}

/**
 * Pure ECharts mapping over backend bands + band transitions. No rank series is
 * inspected: absent/invalid backend data yields an empty option (`hasData: false`).
 * The returned object is a valid ECharts option plus the model fields (`nodes`,
 * `links`, `transitions`) so the backend counts can be asserted without canvas state.
 */
export function buildTransitionSankey(input: TransitionSankeyInput): TransitionSankeyOption {
  const bands: TransitionBand[] = (input.bands ?? [])
    .filter(
      (band) =>
        band != null &&
        typeof band.id === "string" &&
        band.id !== "" &&
        typeof band.label === "string" &&
        band.label !== "",
    )
    .map((band, index) => ({
      id: band.id,
      label: band.label,
      fill: BAND_FILLS[index % BAND_FILLS.length],
      minRank: band.min_rank,
      maxRank: band.max_rank,
    }));

  const nodes: TransitionSankeyNode[] = bands.flatMap((band) => [
    {
      name: nodeName(band, "now"),
      displayName: band.label,
      side: "now" as const,
      band: band.id,
      itemStyle: { color: band.fill },
      label: { color: TEXT, position: "left" as const },
    },
    {
      name: nodeName(band, "next"),
      displayName: band.label,
      side: "next" as const,
      band: band.id,
      itemStyle: { color: band.fill },
      label: { color: TEXT, position: "right" as const },
    },
  ]);

  const bandById = new Map(bands.map((band) => [band.id, band]));
  const links: TransitionSankeyLink[] = [];
  for (const transition of input.bandTransitions ?? []) {
    if (transition == null) continue;
    const fromBand = bandById.get(transition.source_band);
    const toBand = bandById.get(transition.target_band);
    if (!fromBand || !toBand) continue;
    const value =
      typeof transition.count === "number" && Number.isFinite(transition.count)
        ? Math.round(transition.count)
        : 0;
    if (value <= 0) continue;
    links.push({
      source: nodeName(fromBand, "now"),
      target: nodeName(toBand, "next"),
      value,
      sourceBand: fromBand.id,
      targetBand: toBand.id,
      sourceFill: fromBand.fill,
      lineStyle: { color: alpha(fromBand.fill, 0.32), opacity: 0.9 },
    });
  }

  const transitions =
    typeof input.transitionN === "number" && Number.isFinite(input.transitionN)
      ? Math.round(input.transitionN)
      : links.reduce((sum, link) => sum + link.value, 0);

  const option = {
    ...baseOption(TRANSITION_ARIA_DESCRIPTION),
    tooltip: tooltipStyle<TransitionTooltipParam | TransitionTooltipParam[]>("item", (params) =>
      formatTransitionTooltip(params),
    ),
    series: [
      {
        type: "sankey",
        left: 88,
        right: 88,
        top: 12,
        bottom: 12,
        nodeWidth: 12,
        nodeGap: 10,
        draggable: false,
        emphasis: { focus: "adjacency" },
        label: {
          show: true,
          color: TEXT,
          fontSize: LABEL_FONT,
          formatter: (params: { name?: string }) => labelFromNode(params?.name),
        },
        labelLayout: { hideOverlap: true },
        lineStyle: {
          color: "source",
          opacity: 0.32,
          curveness: 0.5,
        },
        itemStyle: { borderWidth: 0, borderRadius: 2 },
        data: nodes,
        links,
      },
    ],
  } as unknown as TransitionSankeyOption;

  return Object.assign(option, {
    hasData: links.length > 0,
    bands,
    nodes,
    links,
    transitions,
    bandLinkCount: links.length,
  });
}

/**
 * Month-to-month band moves, with direct labels rather than a colour legend.
 * The Sankey encodes where sectors came from and where they went.
 */
export function RankTransitionSankey(props: RankTransitionSankeyProps) {
  const option = createMemo(() =>
    buildTransitionSankey({
      bands: props.bands,
      bandTransitions: props.bandTransitions,
      transitionN: props.transitionN,
    }),
  );
  const windowLabel = () =>
    typeof props.years === "number" && Number.isFinite(props.years) ? `${props.years}Y` : "";
  const title = () =>
    windowLabel()
      ? `Rank transitions · ${windowLabel()} band flows`
      : "Rank transitions · band flows across the lookback";
  const toBandLabel = () =>
    windowLabel() ? `To band · ${windowLabel()} aggregate` : "To band · aggregate";

  return (
    <div class="flex min-w-0 flex-col gap-1">
      <div class="flex flex-col gap-0.5">
        <Show when={props.showHeader !== false}>
          <span
            data-testid="history-rank-transition-title"
            class="text-ui-micro font-semibold text-fin-text"
          >
            {title()}
          </span>
        </Show>
        <span class="text-ui-micro text-fin-text-muted">counts of monthly band moves</span>
        <Show when={option().hasData}>
          <div
            data-testid="history-rank-transition-key"
            class="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-micro text-fin-text-muted"
          >
            <For each={option().bands}>
              {(band) => (
                <span class="inline-flex items-center gap-1">
                  <span
                    aria-hidden="true"
                    class="inline-block h-2 w-2 rounded-sm"
                    style={{ "background-color": band.fill }}
                  />
                  <span>{band.label}</span>
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={option().hasData}>
          <div
            data-testid="history-rank-transition-columns"
            class="flex items-center justify-between text-ui-micro text-fin-text-muted"
          >
            <span>From band</span>
            <span>{toBandLabel()}</span>
          </div>
        </Show>
      </div>
      <Show
        when={option().hasData}
        fallback={
          <div
            data-testid="history-rank-transition"
            class="py-3 text-center text-ui-micro text-fin-text-muted"
          >
            <div data-testid="history-rank-transition-empty">No rank transitions to show</div>
          </div>
        }
      >
        <div
          data-testid="history-rank-transition"
          class="min-w-0"
          aria-label={TRANSITION_ARIA_DESCRIPTION}
        >
          <EChart
            option={option()}
            data-testid="history-rank-transition-sankey"
            style={{
              height: `${TRANSITION_CHART_HEIGHT}px`,
              flex: "none",
              width: "100%",
              "min-height": "0px",
            }}
          />
        </div>
      </Show>
    </div>
  );
}
