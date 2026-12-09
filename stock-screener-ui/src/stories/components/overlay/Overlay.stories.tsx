import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import { alpha, Box, Button, Group, Overlay, Stack, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { Page, Readout, SampleRow, Specimen, SpecimenGrid, Stage } from "./fixtures";

const meta: Meta = {
  title: "Design System/Components/Overlay/Overlay",
  tags: ["autodocs"],
  // html-vite types `component` as a render function over a flat Args bag;
  // Solid components require concrete props, so the real component is cast here.
  component: Overlay as unknown as Meta["component"],
  parameters: {
    docs: {
      description: {
        component:
          "Overlay is a translucent backdrop that fills its container (`fixed={false}`) or the viewport (`fixed`, the default). `color` sets the background, `opacity` dims the whole layer, `blur` applies a backdrop-filter, `zIndex` controls stacking and `center` wraps children in a centred flex box. It is a plain layer: it does not trap focus or dismiss itself — wire `onClick` for that.",
      },
    },
  },
  argTypes: {
    color: { control: "text", description: "CSS colour for the layer; defaults to a palette-derived translucent black." },
    opacity: { control: { type: "range", min: 0, max: 1, step: 0.05 }, description: "Opacity of the whole layer." },
    blur: { control: { type: "number", min: 0, step: 1 }, description: "backdrop-filter blur in px (the prop also accepts a CSS length)." },
    zIndex: { control: "text", description: "z-index for the layer." },
    fixed: { control: "boolean", description: "Position fixed to the viewport (true) or absolute in the parent (false)." },
    center: { control: "boolean", description: "Wrap children in a centred flex container." },
  },
};
export default meta;
type Story = StoryObj;

function BackdropContent() {
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>Underlying panel content</Text>
      <Text size="xs" c="dimmed">The layer sits over this copy; the dimming affects the layer, not the panel.</Text>
      <SampleRow label="Universe" value="NIFTY 500" />
      <SampleRow label="Rows" value="214 scanned" />
    </Stack>
  );
}

function FrozenCard(props: { title: string; body: string }) {
  return (
    <Box
      style={{
        padding: "12px 16px",
        border: "1px solid var(--color-fin-border)",
        "border-radius": "4px",
        background: "var(--color-fin-surface)",
        "box-shadow": palette.DIALOG_SHADOW,
        "max-width": "340px",
      }}
    >
      <Stack gap="xs">
        <Text size="sm" fw={600}>{props.title}</Text>
        <Text size="xs" c="text">{props.body}</Text>
      </Stack>
    </Box>
  );
}

export const BlurAndOpacity: Story = {
  render: () =>
    solidStory(() => {
      const [blur, setBlur] = createSignal(0);
      const [opacity, setOpacity] = createSignal(0.5);
      const [tinted, setTinted] = createSignal(false);
      return (
        <Page>
          <Specimen
            title="Blur and opacity"
            note="Dim or blur the panel and switch the backdrop tint; the card above stays readable while the layer is on."
          >
            <Stack gap="sm">
              <Group gap="xs" wrap="wrap" align="center">
                <Button size="xs" variant={blur() ? "filled" : "outline"} onClick={() => setBlur((v) => (v ? 0 : 4))}>
                  {blur() ? "Soft blur on" : "Blur off"}
                </Button>
                <Button size="xs" variant={opacity() < 0.5 ? "filled" : "outline"} onClick={() => setOpacity((v) => (v < 0.5 ? 0.8 : 0.3))}>
                  {opacity() < 0.5 ? "Dim to 80%" : "Lighten to 30%"}
                </Button>
                <Button size="xs" variant={tinted() ? "filled" : "outline"} onClick={() => setTinted((v) => !v)}>
                  {tinted() ? "Neutral tint" : "Brand tint"}
                </Button>
              </Group>
              <Readout>{tinted() ? "Brand-tinted backdrop" : "Neutral backdrop"}</Readout>
              <Stage height={200}>
                <BackdropContent />
                <Overlay
                  fixed={false}
                  blur={blur()}
                  opacity={opacity()}
                  color={tinted() ? alpha(palette.PRIMARY, 0.35) : undefined}
                />
                <Box style={{ position: "relative", "z-index": 2, "margin-top": "12px" }}>
                  <FrozenCard title="Layer readout" body="Adjust the controls above to compare the backdrop." />
                </Box>
              </Stage>
            </Stack>
          </Specimen>
        </Page>
      );
    }),
};

export const ClickToDismiss: Story = {
  render: () =>
    solidStory(() => {
      const [visible, setVisible] = createSignal(true);
      const [clicks, setClicks] = createSignal(0);
      return (
        <Page>
          <Specimen title="Click to dismiss" note="A click on the backdrop counts a dismissal here; the layer does not close on its own.">
            <Stack gap="sm">
              <Group gap="xs" wrap="wrap">
                <Button size="xs" variant="outline" onClick={() => setVisible((v) => !v)}>
                  {visible() ? "Hide overlay" : "Show overlay"}
                </Button>
                <Button size="xs" variant="outline" onClick={() => setClicks(0)}>Reset click count</Button>
              </Group>
              <Readout>{clicks()} backdrop click{clicks() === 1 ? "" : "s"} recorded</Readout>
              <Stage height={240}>
                <BackdropContent />
                <Show when={visible()}>
                  <Overlay fixed={false} center zIndex={2} onClick={() => setClicks((c) => c + 1)}>
                    <Box style={{ "margin-top": "48px" }}>
                      <FrozenCard title="Centred card" body="Click the backdrop to count a dismissal event." />
                    </Box>
                  </Overlay>
                </Show>
              </Stage>
            </Stack>
          </Specimen>
        </Page>
      );
    }),
};

export const Playground: Story = {
  args: {
    opacity: 0.5,
    blur: 0,
    fixed: false,
    center: true,
    zIndex: 2,
  },
  render: (args) =>
    solidStory(() => (
      <Page>
        <Specimen title="Playground" note="Use the controls to change dimming, blur and alignment; the card stays above the layer.">
          <Stage height={260}>
            <BackdropContent />
            <Overlay
              fixed={Boolean(args.fixed)}
              center={Boolean(args.center)}
              opacity={Number(args.opacity ?? 0.5)}
              blur={Number(args.blur ?? 0)}
              zIndex={Number(args.zIndex ?? 2)}
            >
              <Box style={{ "margin-top": "72px" }}>
                <FrozenCard title="Overlay child" body="Centred copy stays readable over the dimmed panel." />
              </Box>
            </Overlay>
          </Stage>
        </Specimen>
      </Page>
    )),
};

export const FixedViewportLayer: Story = {
  render: () =>
    solidStory(() => {
      const [visible, setVisible] = createSignal(true);
      return (
        <Page>
          <SpecimenGrid>
            <Specimen title="Fixed layer" note="A full-viewport layer dims the story canvas; a frozen notice shows the open state.">
              <Button size="xs" variant="outline" onClick={() => setVisible((v) => !v)}>
                {visible() ? "Hide layer" : "Show layer"}
              </Button>
            </Specimen>
            <Specimen title="Backdrop content" note="Real panel copy behind the layer.">
              <BackdropContent />
            </Specimen>
          </SpecimenGrid>
          <Show when={visible()}>
            <Overlay fixed center opacity={0.55} zIndex={20}>
              <FrozenCard title="Viewport notice" body="Feed reconnected · quotes are live again." />
            </Overlay>
          </Show>
        </Page>
      );
    }),
};
