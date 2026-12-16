import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button, Stack, Text } from "@/ui";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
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

const SAMPLE_LABEL = "panel error boundary · sample market data";

type BoundaryArgs = {
  label: string;
  resetKey?: string | number | null;
};

const meta: Meta<BoundaryArgs> = {
  title: "App/Components/ErrorBoundary",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Panel/page render-error boundary from src/components/common/ErrorBoundary.tsx. " +
          "It catches JS/render/chunk errors (not browser-process crashes) and shows a generic " +
          "fallback with Try again and Reload page actions. The demo remounts the guarded panel " +
          "from a button, without throwing during render so autodocs stays stable.",
      },
    },
  },
  args: { label: "Market screener" },
  argTypes: {
    label: { control: "text", description: "Short surface name used in the fallback copy." },
    resetKey: { control: false, description: "Changing this value clears a caught error." },
  },
};
export default meta;
type Story = StoryObj<BoundaryArgs>;

export const HealthyChild: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Error boundary — healthy child" note={`${SAMPLE_LABEL} · surface: ${args.label}`}>
        <Section title="Guarded surface" note="The boundary is transparent on the happy path — the child renders normally.">
          <Specimen label="Happy path · frozen reset key" fill>
            <ErrorBoundary label={args.label} resetKey="frozen-session">
              <Text size="sm">The child rendered normally — the boundary is transparent on the happy path.</Text>
            </ErrorBoundary>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const ResetKeyDriven: Story = {
  render: (args) =>
    solidStory(() => {
      const [generation, setGeneration] = createSignal(0);
      return (
        <Gallery title="Error boundary — reset key" note={`${SAMPLE_LABEL} · changing resetKey clears a caught error and remounts the child.`}>
          <Section title="Guarded surface" note="Reopen panel advances the reset generation; the attempt readout proves the remount.">
            <Specimen label={`Panel attempt ${generation() + 1}`} fill>
              <Stack gap="sm">
                <ErrorBoundary label={args.label} resetKey={generation()}>
                  <Text size="sm">{`Market data panel · attempt ${generation() + 1}`}</Text>
                </ErrorBoundary>
                <Text size="xs" c="secondary" aria-live="polite">{`Panel attempt ${generation() + 1}`}</Text>
              </Stack>
            </Specimen>
            <div class="w-fit"><Button size="xs" onClick={() => setGeneration((n) => n + 1)}>Reopen panel</Button></div>
          </Section>
        </Gallery>
      );
    }),
};
