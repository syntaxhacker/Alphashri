import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup, onMount } from "solid-js";
import { MarketMapView } from "@/components/market/MarketMapView";
import type { MarketSizeMetric } from "@/components/market/marketTreemap";
import { solidStory } from "@/stories/solidStory";
import { Box, Button, Text } from "@/ui";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_AGGREGATES, MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/MarketMapView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The flat stock heatmap from src/components/market/MarketMapView.tsx, the first Vis " +
          "renderer. Tile area comes from Size by and the fill from the same metric unless a " +
          "separate Colour by is supplied by the host. The fill's colour domain is the backend " +
          "pre-gate aggregate `aggregates.color_domains[metric]` (from MARKET_AGGREGATES, whose " +
          "per-metric {min,max} bounds are deliberately wider than this 18-row slice's own " +
          "min/max, so the legend shows the backend domain winning); without aggregates the " +
          "component falls back to the visible rows' min/max. Tiles are an ECharts canvas in a " +
          "bounded flex parent. Rows-only props: no loading/error surface, so populated metrics " +
          "plus empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const heatmapStory = (sizeBy: MarketSizeMetric, title: string, rows: typeof MARKET_ROWS) =>
  solidStory(() => (
    <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · backend color_domains · 18 liquid names`}>
      <ChartStage height={CHART_STAGE_HEIGHT}>
        <MarketMapView rows={rows} sizeBy={sizeBy} aggregates={MARKET_AGGREGATES} />
      </ChartStage>
    </ChartStoryFrame>
  ));

/** Default host wiring: size and colour both track day change. */
export const Populated: Story = {
  name: "Populated · sized by day change",
  render: () => heatmapStory("change_pct", "Market heatmap · day change", MARKET_ROWS),
};

/** Area follows market cap while fill stays on the same single metric model. */
export const SizedByMarketCap: Story = {
  name: "Populated · sized by market cap",
  render: () => heatmapStory("market_cap", "Market heatmap · market cap", MARKET_ROWS),
};

/** Area and fill track relative volume (0–8 backend domain). */
export const SizedByRelativeVolume: Story = {
  name: "Populated · sized by relative volume",
  render: () => heatmapStory("relative_volume", "Market heatmap · relative volume", MARKET_ROWS),
};

/** No rows means no drawable tiles, so the canvas is never mounted; aggregates stay universe-level. */
export const Empty: Story = {
  name: "Empty · filtered to nothing",
  render: () => heatmapStory("change_pct", "Market heatmap · empty", []),
};

const shuffleRows = (rows: typeof MARKET_ROWS): typeof MARKET_ROWS =>
  rows.map((row) => {
    const rand = (min: number, max: number) => min + Math.random() * (max - min);
    const jitter = (base: number, pct: number) => Math.max(1, Math.round(base * (1 + (Math.random() * 2 - 1) * pct)));
    return {
      ...row,
      change: Number(rand(-4.5, 4.5).toFixed(2)),
      perfW: Number(rand(-6, 6).toFixed(2)),
      relativeVolume: Number(rand(0.4, 5.5).toFixed(2)),
      marketCapCr: jitter(row.marketCapCr ?? 500_000, 0.25),
      volume: jitter(row.volume ?? 1_000_000, 0.4),
    };
  });

/**
 * Motion specimen: local rows are re-shuffled on demand (or every 1.5s) so tile
 * size and color retarget and the treemap tweens. Row identity stays stable by
 * symbol; each update is a fresh array reference so Solid/ECharts see the change.
 *
 * The Before/After toggle forces the effective prefers-reduced-motion state so the
 * snap-vs-spring difference is visible without changing OS settings.
 */
export const Motion: Story = {
  name: "Motion · randomize values to see tween",
  render: () =>
    solidStory(() => {
      const [rows, setRows] = createSignal<typeof MARKET_ROWS>(MARKET_ROWS.map((row) => ({ ...row })));
      const [auto, setAuto] = createSignal(false);
      const [realReducedMotion, setRealReducedMotion] = createSignal(false);
      const [mode, setMode] = createSignal<"after" | "before">("after");

      const reducedMotion = () => mode() === "before" || realReducedMotion();
      const shuffle = () => setRows((current) => shuffleRows(current));
      let notifyMotionMode: () => void = () => {};

      onMount(() => {
        const realMatchMedia = window.matchMedia.bind(window);
        const reduceQuery = "(prefers-reduced-motion: reduce)";
        const listeners = new Set<(event: MediaQueryListEvent) => void>();

        const realMql = realMatchMedia(reduceQuery);
        notifyMotionMode = () => {
          const matches = mode() === "before" || realMql.matches;
          const event = { matches, media: reduceQuery } as MediaQueryListEvent;
          for (const listener of listeners) listener(event);
        };

        const syncReal = () => {
          setRealReducedMotion(realMql.matches);
          notifyMotionMode();
        };
        syncReal();

        window.matchMedia = ((query: string): MediaQueryList => {
          const real = realMatchMedia(query);
          if (query !== reduceQuery) return real;
          return {
            get matches() {
              return mode() === "before" || real.matches;
            },
            media: query,
            onchange: null,
            addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
              if (_type === "change") {
                listeners.add(listener as (event: MediaQueryListEvent) => void);
                return;
              }
              real.addEventListener(_type, listener);
            },
            removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
              if (_type === "change") {
                listeners.delete(listener as (event: MediaQueryListEvent) => void);
                return;
              }
              real.removeEventListener(_type, listener);
            },
            addListener: (listener: (event: MediaQueryListEvent) => void) => {
              listeners.add(listener);
            },
            removeListener: (listener: (event: MediaQueryListEvent) => void) => {
              listeners.delete(listener);
            },
            dispatchEvent: (event: Event) => real.dispatchEvent(event),
          } as MediaQueryList;
        }) as typeof window.matchMedia;

        realMql.addEventListener("change", syncReal);
        onCleanup(() => {
          window.matchMedia = realMatchMedia;
          realMql.removeEventListener("change", syncReal);
          listeners.clear();
        });

        const timer = window.setInterval(() => {
          if (auto()) shuffle();
        }, 1500);
        onCleanup(() => window.clearInterval(timer));
      });

      const setMotionMode = (next: "after" | "before") => {
        if (mode() === next) return;
        setMode(next);
        notifyMotionMode();
      };

      return (
        <ChartStoryFrame
          title="Market heatmap · motion"
          detail={`${SNAPSHOT_LABEL} · shuffle change/perf_1w/relative_volume/market_cap/volume`}
        >
          <Box style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap", "margin-bottom": "8px" }}>
            <Button
              size="xs"
              variant={mode() === "after" ? "filled" : "default"}
              onClick={() => setMotionMode("after")}
              data-pressed={mode() === "after" ? "true" : "false"}
              data-testid="market-map-motion-after"
            >
              After (spring tween)
            </Button>
            <Button
              size="xs"
              variant={mode() === "before" ? "filled" : "default"}
              onClick={() => setMotionMode("before")}
              data-pressed={mode() === "before" ? "true" : "false"}
              data-testid="market-map-motion-before"
            >
              Before (snap, no tween)
            </Button>
            <Button size="xs" variant="light" onClick={shuffle} data-testid="market-map-shuffle">
              Shuffle values
            </Button>
            <Button
              size="xs"
              variant={auto() ? "filled" : "default"}
              onClick={() => setAuto((v) => !v)}
              data-pressed={auto() ? "true" : "false"}
              data-testid="market-map-auto-shuffle"
            >
              Auto shuffle: {auto() ? "on" : "off"}
            </Button>
            <Text size="xs" c="dimmed" data-testid="market-map-reduced-motion">
              reduced motion: {reducedMotion() ? "on" : "off"}
            </Text>
          </Box>
          <ChartStage height={CHART_STAGE_HEIGHT}>
            {mode() === "before" ? (
              <MarketMapView rows={rows()} sizeBy="change_pct" aggregates={MARKET_AGGREGATES} />
            ) : (
              <MarketMapView rows={rows()} sizeBy="change_pct" aggregates={MARKET_AGGREGATES} />
            )}
          </ChartStage>
        </ChartStoryFrame>
      );
    }),
};
