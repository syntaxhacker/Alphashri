import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button, Group, Stack, Text } from "@/ui";
import {
  CompactPage,
  CompactPanel,
  CompactStat,
  CompactStatGrid,
} from "@/components/common/compact";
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

const FIXTURE_LABEL = "frozen NIFTY desk snapshot · 2026-11-20 09:15 IST";
const SPOT = "23,450.85";

type CompactArgs = {
  cols: number;
  padded: boolean;
  flush: boolean;
  dense: boolean;
};

const meta: Meta<CompactArgs> = {
  title: "App/Components/CompactPanels",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Compact layout primitives from src/components/common/compact.tsx. " +
          "`CompactPanel` is the one-border panel with an uppercase mono header; " +
          "`CompactStat` / `CompactStatGrid` form a single row of cells with divide lines; " +
          "`CompactPage` is the scrollable page shell. Theme tokens are used throughout, " +
          "never baked palette colours.",
      },
    },
  },
  args: { cols: 4, padded: true, flush: false, dense: false },
  argTypes: {
    cols: { control: { type: "range", min: 1, max: 6, step: 1 }, description: "CompactStatGrid cells per row (defaults to 4)." },
    padded: { control: "boolean", description: "Panel body padding on/off." },
    flush: { control: "boolean", description: "Edge-to-edge header divider aligned to the grid." },
    dense: { control: "boolean", description: "Smaller CompactStat fonts and tighter padding." },
  },
};
export default meta;
type Story = StoryObj<CompactArgs>;

/** Controls bind to the panel and stat grid props. */
export const Playground: Story = {
  render: (args) =>
    solidStory(() => {
      const [status, setStatus] = createSignal("Frozen snapshot · 458 strike rows · 09:15:00 IST");
      return (
        <Gallery title="Compact panels — playground" note={`${FIXTURE_LABEL} · cols ${args.cols} · padded ${args.padded} · flush ${args.flush} · dense ${args.dense}`}>
          <Section title="Option-chain panel + stat strip" note="The controls above drive padding, flush header, column count and density. Refresh only updates the local status line.">
            <Specimen label="NIFTY option chain · spot 23,450.85" fill>
              <Stack gap="md">
                <CompactPanel
                  title="NIFTY option chain"
                  description={`Spot ${SPOT} · 26 Nov 2026 expiry`}
                  padded={args.padded}
                  flush={args.flush}
                  action={
                    <Button
                      size="xs"
                      aria-label="Refresh chain"
                      onClick={() => setStatus("Refresh requested — no live feed in this specimen; the 458 frozen rows are unchanged.")}
                    >
                      Refresh
                    </Button>
                  }
                  testId="story-compact-panel"
                >
                  <Text size="xs" c="secondary">{status()}</Text>
                </CompactPanel>
                <CompactStatGrid cols={args.cols}>
                  <CompactStat label="Spot" value={SPOT} hint="+18.42 (0.08%)" tone="success" dense={args.dense} />
                  <CompactStat label="PCR (OI)" value="1.12" tone="success" dense={args.dense} />
                  <CompactStat label="Max Pain" value="23,400" dense={args.dense} />
                  <CompactStat label="Pin Risk" value="HIGH" tone="warning" dense={args.dense} />
                </CompactStatGrid>
              </Stack>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

export const PanelVariations: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Compact panels — variations" note={`${FIXTURE_LABEL} · padded / flush / tight / scrollable bodies.`}>
        <Section title="Padded body" note="Even spacing on every side — the default for a panel with a short status line.">
          <Specimen label="Roomy body" fill>
            <CompactPanel title="Roomy body" description="Even spacing on every side" padded>
              <Text size="xs">The status line sits inside the panel with clear space around it.</Text>
            </CompactPanel>
          </Specimen>
        </Section>
        <Section title="Flush header" note="The heading divider reaches both edges, aligned to the grid outside the panel.">
          <Specimen label="Flush" fill>
            <CompactPanel title="Flush" description="Heading reaches both edges" flush>
              <div style={{ padding: "8px", "border-top": "1px solid var(--color-fin-border)" }}>
                <Text size="xs">The heading line spans the panel; the status text below stays inset.</Text>
              </div>
            </CompactPanel>
          </Specimen>
        </Section>
        <Section title="Tight body" note="No panel padding — the caller supplies a small inset so text stays off the border.">
          <Specimen label="Tight body" fill>
            <CompactPanel title="Tight body" description="Status text close to the edges" padded={false}>
              <div style={{ padding: "8px" }}>
                <Text size="xs">Only a small inset keeps the status text off the panel border.</Text>
              </div>
            </CompactPanel>
          </Specimen>
        </Section>
        <Section title="Scrollable body" note="More rows below — scroll inside the panel to see them.">
          <Specimen label="Scrollable · 6 frozen rows" fill>
            <div style={{ height: "120px", display: "flex" }}>
              <CompactPanel title="Scrollable" description="More rows below" scrollable>
                <Stack gap="xs">
                  <Text size="xs">First frozen row</Text>
                  <Text size="xs">Second frozen row</Text>
                  <Text size="xs">Third frozen row</Text>
                  <Text size="xs">Fourth frozen row</Text>
                  <Text size="xs">Fifth frozen row</Text>
                  <Text size="xs">Sixth frozen row</Text>
                </Stack>
              </CompactPanel>
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const StatVariations: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Compact stats — variations" note={`${FIXTURE_LABEL} · tones, hints and dense cells.`}>
        <Section title="Tones and hints" note="One divided strip: gain, loss, margin pressure and feed state.">
          <Specimen label="4 cells · semantic tones" fill>
            <CompactStatGrid cols={4}>
              <CompactStat label="Net P&L" value="+₹2,883.75" tone="success" hint="gross ₹3,101" />
              <CompactStat label="Day P&L" value="-₹1,880.00" tone="error" hint="RELIANCE" />
              <CompactStat label="Margin" value="82%" tone="warning" />
              <CompactStat label="Feed" value="DELAYED" tone="info" />
            </CompactStatGrid>
          </Specimen>
        </Section>
        <Section title="Dense cells" note="Six tighter cells for a header strip — smaller type, same divide lines.">
          <Specimen label="6 cells · dense" fill>
            <CompactStatGrid cols={6}>
              <CompactStat label="Spot" value={SPOT} dense />
              <CompactStat label="PCR" value="1.12" dense />
              <CompactStat label="Max Pain" value="23,400" dense />
              <CompactStat label="Pin Risk" value="HIGH" tone="warning" dense />
              <CompactStat label="OI" value="1.20M" dense />
              <CompactStat label="Volume" value="842K" dense />
            </CompactStatGrid>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const PageShell: Story = {
  render: () =>
    solidStory(() => {
      const [choice, setChoice] = createSignal("none");
      return (
        <Gallery title="Compact page shell" note={`${FIXTURE_LABEL} · the page body scrolls; the header stays in flow.`}>
          <Section title="Frozen desk page" note="Page actions A/B only update the local readout below the panel — the snapshot never changes.">
            <Specimen label="CompactPage · 360px frame" fill>
              <div style={{ width: "100%", height: "360px" }}>
                <CompactPage
                  title="Frozen desk page"
                  description={FIXTURE_LABEL}
                  actions={
                    <Group gap="xs" align="center" wrap="wrap">
                      <Button size="xs" aria-label="Page action A" onClick={() => setChoice("A")}>A</Button>
                      <Button size="xs" aria-label="Page action B" onClick={() => setChoice("B")}>B</Button>
                    </Group>
                  }
                >
                  <Stack gap="sm">
                    <CompactPanel title="Snapshot" description="09:15:00 IST">
                      <Text size="xs">The page body scrolls; the header stays in flow.</Text>
                    </CompactPanel>
                    <Text size="xs" c="dimmed">
                      {choice() === "none" ? "No page action selected yet." : `Action ${choice()} selected — this frozen snapshot is unchanged.`}
                    </Text>
                    <CompactStatGrid cols={4}>
                      <CompactStat label="Spot" value={SPOT} />
                      <CompactStat label="PCR" value="1.12" />
                      <CompactStat label="Max Pain" value="23,400" />
                      <CompactStat label="Feed" value="DELAYED" tone="info" />
                    </CompactStatGrid>
                  </Stack>
                </CompactPage>
              </div>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};
