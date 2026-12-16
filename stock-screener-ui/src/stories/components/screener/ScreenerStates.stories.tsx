import type { Meta, StoryObj } from "@storybook/html-vite";
import { ScreenerEmpty } from "@/components/screener/ScreenerEmpty";
import { ScreenerErrorPanel } from "@/components/screener/ScreenerErrorPanel";
import { ScreenerLoading } from "@/components/screener/ScreenerLoading";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

/** Region-level states fill the screener content region: page-width frame. */
const PAGE_WIDTH = 1180;

const meta: Meta = {
  title: "App/Screener/ScreenerStates",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Region-level screener states from src/components/screener: ScreenerLoading (loader + " +
          "optional message), ScreenerEmpty (database-off icon + fixed heading + message prop) " +
          "and ScreenerErrorPanel (alert icon, error text and a Retry button wired to onRefresh). " +
          "ScreenerContent swaps exactly one of these into the table region; see ScreenerTable.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;
const noop = () => undefined;

export const LoadingDefault: Story = {
  name: "ScreenerLoading · default",
  parameters: {
    docs: { description: { story: "Bare loader + heading, centred in the content region." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Loading screener" testId="story-screener-loading-frame">
          <ScreenerLoading />
        </DemoPanel>
      </DemoStack>
    )),
};

export const LoadingWithMessage: Story = {
  name: "ScreenerLoading · with message",
  parameters: {
    docs: { description: { story: "The optional message renders as a second, dimmed line under the heading." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Loading screener · scanning" testId="story-screener-loading-msg-frame">
          <ScreenerLoading message="Scanning 52-week range setups across NSE…" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const EmptyDefault: Story = {
  name: "ScreenerEmpty · default message",
  parameters: {
    docs: { description: { story: "Fixed 'No results found' heading with the default dimmed line." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="No results" testId="story-screener-empty-frame">
          <ScreenerEmpty />
        </DemoPanel>
      </DemoStack>
    )),
};

export const EmptyCustomMessage: Story = {
  name: "ScreenerEmpty · custom message",
  parameters: {
    docs: {
      description: {
        story:
          "The heading stays 'No results found'; only the dimmed line under it takes the message prop.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="No results · custom message" testId="story-screener-empty-custom-frame">
          <ScreenerEmpty message="No stocks match the current filters — widen the RSI or volume range." />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ErrorPanel: Story = {
  name: "ScreenerErrorPanel · with retry",
  parameters: {
    docs: {
      description: {
        story:
          "The error string is the scan failure verbatim; Retry calls onRefresh (a no-op in the story).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener failed to load" testId="story-screener-error-frame">
          <ScreenerErrorPanel error="Screener scan failed (HTTP 503): upstream unavailable" onRefresh={noop} />
        </DemoPanel>
      </DemoStack>
    )),
};
