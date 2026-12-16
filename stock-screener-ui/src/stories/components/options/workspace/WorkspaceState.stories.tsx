import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack } from "@/ui";
import { WorkspaceState, type WorkspaceStateKind } from "@/components/options/workspace/common/WorkspaceState";
import { solidStory } from "@/stories/solidStory";
import { NARROW, Specimen, WS_RIGHT_W } from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/WorkspaceState",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "One-line loading/error/empty slot shared by every workspace panel. Copy is honest about missing " +
          "data; any optional action is a local handler. No units, feed or as-of are implied by the slot.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const KIND: Record<WorkspaceStateKind, string> = {
  loading: "Loading chain · NIFTY 26-Nov as of 09:15 IST",
  error: "Feed unavailable — no chain rows for 2026-11-26",
  empty: "No open positions",
};

function States(props: { withAction?: boolean }) {
  return (
    <Stack gap="xs">
      {(["loading", "error", "empty"] as const).map((kind) => (
        <Box style={{ border: "1px solid var(--color-fin-border)" }}>
          <WorkspaceState
            kind={kind}
            message={KIND[kind]}
            {...(props.withAction && kind !== "loading" ? { actionLabel: "Retry", onAction: () => undefined } : {})}
          />
        </Box>
      ))}
    </Stack>
  );
}

export const AllStates: Story = {
  name: "States · loading / error / empty",
  parameters: {
    docs: { description: { story: "All three states with frozen as-of copy; retry is a local no-op spy." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_RIGHT_W}>
        <States withAction />
      </Specimen>
    )),
};

export const NarrowStates: Story = {
  name: "States · narrow 390",
  parameters: {
    docs: { description: { story: "Same states at 390px; long messages truncate and the action stays reachable." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW}>
        <States />
      </Specimen>
    )),
};
