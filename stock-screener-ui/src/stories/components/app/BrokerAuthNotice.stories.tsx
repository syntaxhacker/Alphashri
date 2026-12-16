import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { BrokerAuthNotice } from "@/components/common/BrokerAuthNotice";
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

type NoticeArgs = {
  size: "xs" | "sm";
};

const meta: Meta<NoticeArgs> = {
  title: "App/Components/BrokerAuthNotice",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The broker reconnect notice from src/components/common/BrokerAuthNotice.tsx. It is a single " +
          "warning Alert with an icon, title, description and an `action` link. Options and broker " +
          "panels show it only when the typed API error kind is `auth` or `unauthorized`; a 500 or a " +
          "stale connection flag never produces this copy. The action opens Settings.",
      },
    },
  },
  args: { size: "xs" },
  argTypes: {
    size: { control: "inline-radio", options: ["xs", "sm"], description: "Text size used on the dense and roomy surfaces." },
  },
};
export default meta;
type Story = StoryObj<NoticeArgs>;

const renderNotice = (args: NoticeArgs, heading: string, note: string) =>
  solidStory(() => (
    <Gallery title={heading} note={note}>
      <Section title="Connect required" note="Shown by options and broker panels after a broker 401 — never for a 500 or a stale flag.">
        <div style={{ "max-width": "560px" }}>
          <BrokerAuthNotice size={args.size} connectTestId="story-broker-auth-connect" />
        </div>
      </Section>
    </Gallery>
  ));

/** Compact variant used by dense option-chain toolbars. */
export const Default: Story = {
  render: (args) => renderNotice(args, "Broker connection — reconnect prompt", "The compact warning alert sits inline above an option chain."),
};

/** Roomier variant for a panel that has space for a full sentence. */
export const Roomy: Story = {
  render: (args) => renderNotice({ ...args, size: "sm" }, "Broker connection — roomy variant", "The same warning alert at the larger text size, for panels with room for a full sentence."),
};

/** Both dense and roomy tiers side by side for a direct comparison. */
export const BothSizes: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Broker connection — both sizes" note="One warning alert, two text tiers: the Settings action stays outside the description.">
        <Section title="Dense (xs)" note="Option-chain and analytics toolbars.">
          <div style={{ "max-width": "560px" }}>
            <BrokerAuthNotice size="xs" connectTestId="story-broker-auth-connect-xs" />
          </div>
        </Section>
        <Section title="Roomy (sm)" note="Panels with room for a full sentence.">
          <div style={{ "max-width": "560px" }}>
            <BrokerAuthNotice size="sm" connectTestId="story-broker-auth-connect-sm" />
          </div>
        </Section>
      </Gallery>
    )),
};
