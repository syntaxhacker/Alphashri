import type { JSX } from "solid-js";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import type { ChartPreviewData, PreviewCandle } from "@/api/chartPreview";
import { ExpandedPanel } from "@/components/common/preview/ExpandedPanel";
import { HoverPreview } from "@/components/common/preview/HoverPreview";
import { RETRY_MESSAGE } from "@/components/common/preview/request";
import type { ChartInstanceBox } from "@/components/common/preview/types";
import { Button, Group, Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";

/** Gallery frame local to this file (StoryFrame's DemoPanel hides its chrome). */
function Gallery(props: { title: string; note: string; children: JSX.Element }) {
  return (
    <Stack gap="md" style={{ width: "100%", "max-width": "1120px", margin: "0 auto" }}>
      <Stack gap="xs">
        <Text size="lg" fw={700}>{props.title}</Text>
        <Text size="xs" c="dimmed">{props.note}</Text>
      </Stack>
      {props.children}
    </Stack>
  );
}

function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <div
      class="flex flex-col gap-2 rounded-md border p-4"
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface-alt)" }}
    >
      <Stack gap="xs">
        <Text size="sm" fw={700} tt="uppercase" style={{ "letter-spacing": "0.08em" }}>{props.title}</Text>
        {props.note ? <Text size="xs" c="dimmed">{props.note}</Text> : null}
      </Stack>
      {props.children}
    </div>
  );
}

function Specimen(props: { label: string; fill?: boolean; children: JSX.Element }) {
  return (
    <div
      class={`flex min-h-20 flex-col justify-center gap-2 p-4 ${props.fill ? "items-stretch" : "items-center"}`}
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface)", "border-radius": "4px" }}
    >
      <div class={props.fill ? "w-full min-w-0" : ""}>{props.children}</div>
      <Text size="xs" c="dimmed" ta={props.fill ? "left" : "center"}>{props.label}</Text>
    </div>
  );
}

const candle = (
  time: string,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
): PreviewCandle => ({
  time: `2026-11-20T${time}`,
  date: "2026-11-20",
  time_str: time,
  open,
  high,
  low,
  close,
  volume,
});

const CANDLES: PreviewCandle[] = [
  candle("09:15", 23412.4, 23448.7, 23402.1, 23438.5, 182400),
  candle("09:30", 23438.5, 23466.2, 23421.8, 23458.9, 146700),
  candle("09:45", 23458.9, 23472.4, 23440.3, 23462.5, 121300),
  candle("10:00", 23462.5, 23481.6, 23449.2, 23474.8, 138900),
  candle("10:15", 23474.8, 23492.3, 23461.7, 23484.2, 165200),
  candle("10:30", 23484.2, 23495.1, 23470.4, 23479.6, 119800),
  candle("10:45", 23479.6, 23488.0, 23452.9, 23460.3, 154600),
  candle("11:00", 23460.3, 23469.5, 23443.8, 23455.1, 132700),
];

const CHART_DATA: ChartPreviewData = {
  symbol: "NIFTY",
  candles: CANDLES,
  orb_zones: [
    {
      date: "2026-11-20",
      date_raw: "2026-11-20",
      or_high: 23462.5,
      or_low: 23402.1,
      or_end_time: "2026-11-20T10:00",
    },
  ],
  pivot_levels: [
    {
      date: "2026-11-20",
      date_raw: "2026-11-20",
      pp: 23442.6,
      r1: 23482.7,
      s1: 23402.5,
      r2: 23522.8,
      s2: 23362.4,
    },
  ],
  high_52w: 24120.5,
  timeframe: 15,
  or_minutes: 45,
  total_candles: CANDLES.length,
};

type PreviewArgs = {
  state: "data" | "loading" | "error" | "empty";
};

const meta: Meta<PreviewArgs> = {
  title: "App/Components/ChartPreviews",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The two chart preview surfaces from src/components/common/preview/: a pointer-following " +
          "hover card and a larger dialog with timeframe, opening-range and pivot controls. Both " +
          "take the same frozen preview payload, so loading, transport failure and successful " +
          "empty responses can be told apart. Charts are drawn with the lazy ECharts loader.",
      },
    },
  },
  args: { state: "data" },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["data", "loading", "error", "empty"],
      description: "Which caller-owned result state the preview renders.",
    },
  },
};
export default meta;
type Story = StoryObj<PreviewArgs>;

const stateOf = (args: PreviewArgs) => ({
  data: args.state === "data" ? CHART_DATA : null,
  loading: args.state === "loading",
  error: args.state === "error" ? RETRY_MESSAGE : null,
});

const hoverStory = (args: PreviewArgs, x: number, caption: string, heading: string) =>
  solidStory(() => {
    // A narrow canvas stacks the caption above the card; the card must start
    // below it instead of covering the sentence it is illustrating.
    const [narrow, setNarrow] = createSignal(window.innerWidth < 640);
    createEffect(() => {
      const sync = () => setNarrow(window.innerWidth < 640);
      window.addEventListener("resize", sync);
      onCleanup(() => window.removeEventListener("resize", sync));
    });
    const state = stateOf(args);
    const chartBox: ChartInstanceBox = { current: null };
    return (
      <>
        <Gallery title={heading} note={`${caption} · 15m · 20 Nov 2026 session`}>
          <Section title="Pointer card" note="The card follows the pointer and never intercepts clicks; it is non-interactive by design.">
            <Specimen label="NIFTY hover preview · frozen candles" fill>
              <Stack gap="xs" style={{ "max-width": "520px" }}>
                <Text size="sm" fw={600}>{caption}</Text>
                <Text size="xs" c="dimmed">
                  Hover cards are shown at the pointer position below; the card is non-interactive by design.
                </Text>
              </Stack>
            </Specimen>
          </Section>
        </Gallery>
        <HoverPreview
          symbol="NIFTY"
          x={x}
          y={narrow() ? 140 : 72}
          data={state.data}
          loading={state.loading}
          error={state.error}
          chartBox={chartBox}
        />
      </>
    );
  });

const expandedStory = (args: PreviewArgs, heading: string, note: string) =>
  solidStory(() => {
    const [visible, setVisible] = createSignal(true);
    const [retried, setRetried] = createSignal(false);
    const [timeframe, setTimeframe] = createSignal(15);
    const [orMinutes, setOrMinutes] = createSignal(45);
    const state = () => stateOf(retried() && args.state === "error" ? { ...args, state: "data" as const } : args);
    const chartBox: ChartInstanceBox = { current: null };
    return (
      <>
        <Gallery title={heading} note={note}>
          <Section title="Expanded preview" note="Timeframe and opening-range selectors, pivots and the 52-week high. Close the dialog to return to this panel, then reopen it.">
            <Stack gap="sm">
              <Group gap="sm">
                <Button size="sm" onClick={() => setVisible(true)}>Reopen expanded chart</Button>
                <Text size="xs" c="dimmed">Close the dialog to return to this panel.</Text>
              </Group>
              <Text size="xs" fw={600} c="secondary">
                Reference levels (52W High, R1, PP, S1) are one labelled family, named at the
                chart&apos;s right edge.
              </Text>
              <Text size="xs" c="dimmed">
                OR High / OR Low stay dashed. OR Low ≈ S1 (23,402.1 vs 23,402.5) share a label; hover
                shows each exact value. All eight candles remain plotted.
              </Text>
            </Stack>
          </Section>
        </Gallery>
        <Show when={visible()}>
          <ExpandedPanel
            symbol="NIFTY"
            data={state().data}
            loading={state().loading}
            error={state().error}
            timeframe={timeframe()}
            orMinutes={orMinutes()}
            chartBox={chartBox}
            onTimeframeChange={(value) => value && setTimeframe(Number(value))}
            onOrMinutesChange={(value) => value && setOrMinutes(Number(value))}
            onClose={() => setVisible(false)}
            onOpenFull={(symbol) => window.open(`/chart/${encodeURIComponent(symbol)}`, "_blank")}
            onRetry={() => setRetried(true)}
          />
        </Show>
      </>
    );
  });

export const HoverWithData: Story = {
  render: (args) => hoverStory(args, 860, "Frozen NIFTY candles with the opening range drawn.", "Hover preview — NIFTY with data"),
};

export const HoverLoading: Story = {
  render: (args) => hoverStory({ ...args, state: "loading" }, 860, "Waiting for the preview endpoint.", "Hover preview — loading"),
};

/** A failed request suggests hovering away and back. */
export const HoverRetryHint: Story = {
  render: (args) => hoverStory({ ...args, state: "error" }, 860, "A failed request suggests hovering away and back.", "Hover preview — error"),
};

/** A huge pointer position proves the card is clamped inside the viewport. */
export const HoverNearViewportEdge: Story = {
  render: (args) => hoverStory(args, 4000, "Near the viewport edge the card stays fully on screen.", "Hover preview — near viewport edge"),
};

export const ExpandedWithData: Story = {
  render: (args) => expandedStory(args, "Expanded preview — NIFTY with data", "20 Nov 2026 session · eight frozen 15m candles."),
};

export const ExpandedLoading: Story = {
  render: (args) => expandedStory({ ...args, state: "loading" }, "Expanded preview — loading", "20 Nov 2026 session · waiting for the preview endpoint."),
};

export const ExpandedRetry: Story = {
  render: (args) => expandedStory({ ...args, state: "error" }, "Expanded preview — error and retry", "20 Nov 2026 session · Retry swaps the error for the frozen data dialog."),
};

export const ExpandedNoData: Story = {
  render: (args) => expandedStory({ ...args, state: "empty" }, "Expanded preview — no data", "20 Nov 2026 session · a successful empty response, distinct from loading and error."),
};
