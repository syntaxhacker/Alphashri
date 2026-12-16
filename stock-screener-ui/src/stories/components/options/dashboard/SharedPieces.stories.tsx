import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack, Text } from "@/ui";
import { ChartCaption, ChartFrame, ExpiryChips, MetricBand, type MetricVM } from "@/components/options-dashboard/shared";
import { solidStory } from "@/stories/solidStory";
import { PillarSpecimen, useStoryExpiry } from "./dashboardStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dashboard/Shared Pieces",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presentational pieces every dashboard pillar shares: the 30px metric band, the " +
          "focusable aria-labelled chart frame (y-axis unit printed as DOM text, sr-only summary, " +
          "one empty state), the expiry chip row and the one-line chart caption. Expiry selection " +
          "is a local signal; chips keep native button + arrow-key behaviour. No data is fetched.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const METRICS: MetricVM[] = [
  { label: "ATM IV", value: "22.4", testId: "story-vol-atm" },
  { label: "25Δ RR", value: "0.80", testId: "story-vol-rr", tone: "positive" },
  { label: "FIT R²", value: "0.94", testId: "story-vol-r2", tone: "info" },
  { label: "GAMMA FLIP", value: "1420", testId: "story-dealer-flip", tone: "warning" },
  { label: "NET GEX", value: "—", testId: "story-dealer-gex", tone: "negative" },
];

export const MetricBandAndCaptions: Story = {
  name: "SharedPieces · metric band and captions",
  parameters: {
    docs: {
      description: {
        story: "30px metric band (ATM IV 22.4, 25Δ RR 0.80, FIT R² 0.94, gamma flip 1420, net GEX em dash) with plain and reason captions.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <PillarSpecimen width={880} height={220}>
        <Stack gap="sm">
          <MetricBand metrics={METRICS} testId="story-metric-band" />
          <ChartCaption text="26 NOV · 9d · IV smile with RND overlay" testId="story-caption-plain" />
          <ChartCaption
            text="26 NOV · 9d"
            testId="story-caption-reason"
            reason="RV unavailable — no realised-vol history"
          />
          <Text size="xs" c="dimmed">
            A missing metric prints an em dash and never disappears; tone only colours the value.
          </Text>
        </Stack>
      </PillarSpecimen>
    )),
};

const SMILE_OPTION = {
  xAxis: { type: "value", name: "Strike", min: 1350, max: 1490 },
  yAxis: { type: "value", name: "IV %", min: 21, max: 24.5 },
  series: [
    {
      name: "CE IV",
      type: "line",
      smooth: true,
      data: [
        [1380, 23.2],
        [1400, 22.6],
        [1420, 22.4],
        [1440, 22.7],
        [1460, 23.4],
      ],
    },
  ],
};

export const ChartFrames: Story = {
  name: "SharedPieces · chart frames (loaded / empty)",
  parameters: {
    docs: {
      description: {
        story:
          "Side-by-side ChartFrames at page width: the 1,380–1,460 CE IV smile (ATM 22.4) and its empty twin with the no-quotes text.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <PillarSpecimen width={1180} height={520}>
        <Box className="grid" style={{ "grid-template-columns": "1fr 1fr", gap: "8px", height: "100%" }}>
          <ChartFrame
            testId="story-smile-chart"
            label="Implied volatility smile for 26 Nov"
            description="CE implied volatility by strike; ATM 22.4."
            option={SMILE_OPTION}
            optionKey="story-smile|ce"
          />
          <ChartFrame
            testId="story-empty-chart"
            label="Implied volatility smile for 26 Nov"
            description="No quotes for this expiry."
            option={SMILE_OPTION}
            optionKey="story-smile|empty"
            empty
            emptyText="No quotes for this expiry"
          />
        </Box>
      </PillarSpecimen>
    )),
};

function ChipRow() {
  const { expiry, onExpiry } = useStoryExpiry("2026-11-26");
  return (
    <Stack gap="sm">
      <ExpiryChips
        options={[
          { date: "2026-11-26", dte: 9, label: "26 NOV" },
          { date: "2026-12-31", dte: 44, label: "31 DEC" },
        ]}
        selectedExpiry={expiry()}
        onExpiry={onExpiry}
        testId="story-expiry"
      />
      <ExpiryChips options={[]} selectedExpiry={null} onExpiry={onExpiry} testId="story-expiry-empty" />
      <Text size="xs" c="dimmed" className="font-mono tabular-nums">
        {`selected: ${expiry() ?? "—"}`}
      </Text>
    </Stack>
  );
}

export const ExpiryChipRows: Story = {
  name: "SharedPieces · expiry chips (loaded / empty)",
  parameters: {
    docs: {
      description: {
        story: "26 NOV (9d) selected over 31 DEC (44d) with a live signal, plus the empty chip row rendering nothing.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <PillarSpecimen width={880} height={220}>
        <ChipRow />
      </PillarSpecimen>
    )),
};
