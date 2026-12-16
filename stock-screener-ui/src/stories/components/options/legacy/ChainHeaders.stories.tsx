import type { Meta, StoryObj } from "@storybook/html-vite";
import { useTheme } from "@/ui";
import { ChainSubHeader } from "@/components/options/OptionChain/ChainSubHeader";
import { ChainTableHeader } from "@/components/options/OptionChain/ChainTableHeader";
import { getStyles } from "@/components/options/OptionChain/chainStyles";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";

const meta: Meta = {
  title: "App/Options/Legacy/Chain Headers",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The two header rows of the legacy chain grid, staged directly with the real `getStyles` " +
          "layout: CALLS (CE) / STRIKE / PUTS (PE) over the eleven numeric column labels, and the " +
          "compact phone variant keeping only OI and LTP. The full form also appears inside the " +
          "Option Chain Table story; the compact labels are staged here because that story's canvas " +
          "is desktop-width. Numeric columns right-align; the pinned strike column centres.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Headers(props: { compact?: boolean }) {
  const theme = useTheme();
  const styles = getStyles(theme, true, { compact: props.compact ?? false });
  return (
    <>
      <ChainTableHeader theme={theme} styles={styles} />
      <ChainSubHeader styles={styles} compact={props.compact ?? false} />
    </>
  );
}

function renderHeaders(compact: boolean) {
  return solidStory(() => (
    <DemoStack width={1180}>
      <DemoPanel
        title={compact ? "Chain headers · compact" : "Chain headers · full"}
        detail="NIFTY · 24DEC"
        meta={compact ? "OI / LTP only" : "11 numeric columns"}
      >
        <Headers compact={compact} />
      </DemoPanel>
    </DemoStack>
  ));
}

export const FullHeaders: Story = {
  name: "ChainHeaders · full (11 numeric columns)",
  parameters: {
    docs: {
      description: {
        story: "CALLS (CE) / STRIKE / PUTS (PE) over eleven numeric labels at full page width; numeric columns right-align, strike centres.",
      },
    },
  },
  render: () => renderHeaders(false),
};

export const CompactHeaders: Story = {
  name: "ChainHeaders · compact (OI/LTP only)",
  parameters: {
    docs: {
      description: {
        story: "The compact phone variant keeping only OI and LTP per side, staged at the same canvas so the label drop is reviewable.",
      },
    },
  },
  render: () => renderHeaders(true),
};
