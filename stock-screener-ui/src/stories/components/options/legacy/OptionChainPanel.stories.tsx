import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { Box } from "@/ui";
import { OptionChainPanel } from "@/components/options/OptionChain/OptionChainPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, CHAIN_SUMMARY, EXPIRY, EXPIRY_LABEL, SPOT, UNDERLYING } from "../shared/fixtures";
import { renderWithSpotHistory, SPOT_UPTREND } from "./spotHistoryStub";

const meta: Meta = {
  title: "Options/Legacy/Option Chain Panel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Composed legacy chain surface: spot header with live/stale badge, chain summary, the " +
          "chain table and the deep-OI analysis tab, driven entirely by the injectable props. The " +
          "child LiveSpotChart fetches `/api/options/spot-history/:underlying` on mount, so the " +
          "story installs a scoped fetch stub returning frozen 09:15–09:45 IST points; the 15s " +
          "refresh poll calls a local no-op. Fixture: NIFTY 24DEC, spot 24,350, 15 strikes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Panel(props: {
  loading?: boolean;
  error?: string | null;
  rows?: typeof CHAIN_ROWS;
  timestamp?: string;
}) {
  return (
    <Box style={{ height: "640px", "min-height": 0, width: "100%" }}>
      <OptionChainPanel
        selectedUnderlying={UNDERLYING}
        selectedExpiry={EXPIRY_LABEL}
        loading={props.loading ?? false}
        error={props.error ?? null}
        filters={{}}
        spotPrice={SPOT}
        refreshChain={() => undefined}
        strikeMatrix={props.rows ?? CHAIN_ROWS}
        timestamp={props.timestamp}
        summary={CHAIN_SUMMARY}
      />
    </Box>
  );
}

function renderPanel(story: () => JSX.Element): HTMLElement {
  return renderWithSpotHistory(SPOT_UPTREND, () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel
          title="Option chain panel"
          detail={`NIFTY · ${EXPIRY_LABEL} (${EXPIRY}) · spot ${SPOT}`}
          meta={`PCR ${CHAIN_SUMMARY.pcr}`}
        >
          {story()}
        </DemoPanel>
      </DemoStack>
    )),
  );
}

export const LoadedChain: Story = {
  render: () => renderPanel(() => <Panel timestamp="2026-11-27T09:45:00+05:30" />),
};

export const LoadingNoData: Story = {
  render: () => renderPanel(() => <Panel loading rows={[]} />),
};

export const ErrorWithData: Story = {
  render: () =>
    renderPanel(() => <Panel error="Failed to fetch chain data (HTTP 503)" timestamp="2026-11-27T09:45:00+05:30" />),
};

export const EmptyChain: Story = {
  render: () => renderPanel(() => <Panel rows={[]} timestamp="2026-11-27T09:45:00+05:30" />),
};
