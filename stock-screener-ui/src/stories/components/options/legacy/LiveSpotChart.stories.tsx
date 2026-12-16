import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { LiveSpotChart } from "@/components/options/OptionChain/LiveSpotChart";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { UNDERLYING } from "../shared/fixtures";
import {
  renderWithSpotHistory,
  SPOT_DOWNTREND,
  SPOT_UPTREND,
  type SpotHistoryPoint,
} from "./spotHistoryStub";

const meta: Meta = {
  title: "App/Options/Legacy/Live Spot Chart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Sparkline of the underlying's spot history with first/last range and the 5-minute trend " +
          "label. The component fetches `/api/options/spot-history/:underlying` on mount, so each " +
          "story installs a scoped fetch stub returning frozen 09:15–09:45 IST points (no API is " +
          "called). Fewer than two points renders nothing — that blank state is the third story.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function renderChart(history: SpotHistoryPoint[], status = 200, caption?: string): HTMLElement {
  return renderWithSpotHistory(
    history,
    () => (
      <DemoStack width={420}>
        <DemoPanel title="Live spot chart" detail={`${UNDERLYING} · 09:15–09:45 IST`} meta="Stubbed spot-history">
          <Stack gap="xs">
            {caption ? <Text size="xs" c="dimmed">{caption}</Text> : null}
            <LiveSpotChart underlying={UNDERLYING} />
          </Stack>
        </DemoPanel>
      </DemoStack>
    ),
    status,
  );
}

export const Uptrend: Story = {
  name: "LiveSpotChart · uptrend (stubbed)",
  parameters: {
    docs: {
      description: {
        story:
          "Six frozen points 09:15–09:45 IST drifting 24,280 → 24,350 through the scoped spot-history stub; the 5-minute trend label reads up.",
      },
    },
  },
  render: () => renderChart(SPOT_UPTREND),
};

export const Downtrend: Story = {
  name: "LiveSpotChart · downtrend (stubbed)",
  parameters: {
    docs: {
      description: {
        story: "The mirrored session window drifting 24,420 → 24,350 through the same stub.",
      },
    },
  },
  render: () => renderChart(SPOT_DOWNTREND),
};

export const SinglePoint: Story = {
  name: "LiveSpotChart · single point (blank)",
  parameters: {
    docs: {
      description: {
        story: "One stubbed point: fewer than two points renders nothing by design — the designed blank state.",
      },
    },
  },
  render: () =>
    renderChart([{ time: "2026-11-27T09:15:00+05:30", price: 24350 }], 200, "One stubbed point — the chart surface below is absent by design:"),
};

export const FetchError: Story = {
  name: "LiveSpotChart · fetch error (blank)",
  parameters: {
    docs: {
      description: {
        story:
          "The stub answers 503 for spot-history: the component swallows the failure and renders nothing (no error chrome of its own) — captioned so the blank frame is reviewable.",
      },
    },
  },
  render: () => renderChart(SPOT_UPTREND, 503, "Stubbed 503 — the chart surface below is absent:"),
};
