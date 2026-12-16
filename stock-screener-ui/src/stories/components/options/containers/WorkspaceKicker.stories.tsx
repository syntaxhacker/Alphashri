import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import { WorkspaceKicker } from "@/components/options/workspace/common/WorkspaceKicker";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "App/Options/Containers/WorkspaceKicker",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Workspace section kicker (uppercase micro label, OPTIONS_MUTED by default). Props-only: " +
          "children, optional colour override and testid. Shown with the default treatment and an " +
          "explicit palette colour; the colour is a semantic token from @/ui/palette, never a literal.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Variants: Story = {
  name: "WorkspaceKicker · default and overridden colour",
  parameters: {
    docs: {
      description: {
        story:
          "Uppercase micro kicker at panel-header width (440px right-rail specimen): default muted treatment, an explicit palette colour, and a dimmed variant.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack width={440}>
          <Specimen label="WorkspaceKicker · default" detail="OPTIONS_MUTED, uppercase, tracked">
            <Stack gap="sm">
              <WorkspaceKicker>Structure</WorkspaceKicker>
              <WorkspaceKicker data-testid="kicker-custom" c={palette.PRIMARY}>
                Risk
              </WorkspaceKicker>
              <WorkspaceKicker className="opacity-70">Orders</WorkspaceKicker>
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
