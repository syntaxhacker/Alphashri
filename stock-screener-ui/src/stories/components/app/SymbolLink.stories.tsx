import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { SymbolLink } from "@/components/common/SymbolLink";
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

const FIXTURE_LABEL = "frozen symbol links · 2026-11-20 09:15 IST";

type SymbolLinkArgs = {
  symbol: string;
  inAppText: boolean;
  showCopy: boolean;
  showChart: boolean;
  showOptions: boolean;
  size: "xs" | "sm" | "md";
};

const meta: Meta<SymbolLinkArgs> = {
  title: "App/Components/SymbolLink",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared symbol affordance from src/components/common/SymbolLink.tsx. The symbol " +
          "text can be a TradingView link or an in-app button (`inAppText`); the trailing chart " +
          "and options buttons call the app-wide symbol dock. Outside the provider the dock is " +
          "inert, so this component renders safely in Storybook without a Router.",
      },
    },
  },
  args: {
    symbol: "NIFTY",
    inAppText: false,
    showCopy: false,
    showChart: true,
    showOptions: true,
    size: "sm",
  },
  argTypes: {
    symbol: { control: "text", description: "Displayed ticker; also drives the accessible action labels." },
    inAppText: { control: "boolean", description: "Make the symbol text the in-app action and move TV to the ↗ icon." },
    showCopy: { control: "boolean", description: "Show the clipboard action." },
    showChart: { control: "boolean", description: "Show the trailing in-app chart button." },
    showOptions: { control: "boolean", description: "Show the trailing options-chain button." },
    size: { control: "inline-radio", options: ["xs", "sm", "md"], description: "Text size token." },
  },
};
export default meta;
type Story = StoryObj<SymbolLinkArgs>;

/**
 * A row strip mirrors the way symbol links sit in a screener table. The link is
 * sized to its own content so its trailing icons stay beside the symbol instead
 * of drifting to the far edge of the specimen.
 */
const LinkRow = (props: { caption: string; children: JSX.Element }) => (
  <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
    <div class="w-fit max-w-full">{props.children}</div>
    <Text size="xs" c="secondary">{props.caption}</Text>
  </div>
);

export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Symbol link — playground" note={`${FIXTURE_LABEL} · ${args.symbol} · size ${args.size} · static specimen, no in-app dock wired here.`}>
        <Section title="Control-driven link" note="The controls above drive symbol, text mode, trailing actions and size.">
          <Specimen label={args.inAppText ? "Text opens in app · glyphs are static" : "Text opens TradingView · glyphs are static"} fill>
            <LinkRow caption={args.inAppText ? "Text opens in app · glyphs are static" : "Text opens TradingView · glyphs are static"}>
              <SymbolLink
                symbol={args.symbol}
                inAppText={args.inAppText}
                showCopy={args.showCopy}
                showChart={args.showChart}
                showOptions={args.showOptions}
                size={args.size}
                ariaLabel={`Open ${args.symbol} details`}
                testId="story-symbol-playground"
              />
            </LinkRow>
          </Specimen>
        </Section>
        <Section title="Text sizes" note="xs for dense table cells, sm in rows, md in headers.">
          <Stack gap="sm">
            <Specimen label="xs · table cell" fill>
              <LinkRow caption="size xs"><SymbolLink symbol="NIFTY" size="xs" showChart={false} showOptions={false} testId="story-symbol-size-xs" /></LinkRow>
            </Specimen>
            <Specimen label="sm · row" fill>
              <LinkRow caption="size sm (default)"><SymbolLink symbol="NIFTY" size="sm" showChart={false} showOptions={false} testId="story-symbol-size-sm" /></LinkRow>
            </Specimen>
            <Specimen label="md · header" fill>
              <LinkRow caption="size md"><SymbolLink symbol="NIFTY" size="md" showChart={false} showOptions={false} testId="story-symbol-size-md" /></LinkRow>
            </Specimen>
          </Stack>
        </Section>
      </Gallery>
    )),
};

/** Explicit in-app handler keeps all actions local and observable. */
export const ActionVariations: Story = {
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("none");
      const act = (action: string) => (symbol: string) => setLast(`${action}:${symbol}`);
      return (
        <Gallery title="Symbol link — action variations" note={`${FIXTURE_LABEL} · local symbol actions; the app-wide dock is inert in Storybook.`}>
          <Section title="Local handlers" note="Click a glyph or symbol to record the action — nothing leaves this specimen.">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">
                {last() === "none" ? "No symbol action yet · click a glyph or symbol to record one" : `Last action: ${last()} · handled locally`}
              </Text>
              <Specimen label="Chart glyph → local chart handler" fill>
                <LinkRow caption="Chart glyph → local chart handler">
                  <SymbolLink symbol="NIFTY" onOpen={act("chart")} showOptions={false} testId="story-symbol-chart" />
                </LinkRow>
              </Specimen>
              <Specimen label="Copy + chart glyphs" fill>
                <LinkRow caption="Copy glyph + chart → local clipboard and chart handlers">
                  <SymbolLink symbol="RELIANCE" onOpen={act("chart")} showCopy showOptions={false} testId="story-symbol-copy" />
                </LinkRow>
              </Specimen>
              <Specimen label="In-app text + chart" fill>
                <LinkRow caption="TCS text and chart → local in-app handlers">
                  <SymbolLink
                    symbol="TCS"
                    inAppText
                    onOpen={act("in-app")}
                    onTextClick={act("text")}
                    showOptions={false}
                    ariaLabel="Open TCS chart in app"
                    testId="story-symbol-inapp"
                  />
                </LinkRow>
              </Specimen>
              <Specimen label="Plain text (TV off) + secondary name" fill>
                <LinkRow caption="Plain text (TV off) → local text handler; company name below">
                  <SymbolLink
                    symbol="AAPL"
                    market="NASDAQ"
                    tvLink={false}
                    showChart={false}
                    showOptions={false}
                    onTextClick={act("tv-off")}
                    secondary={<Text size="xs" c="secondary" span>Apple Inc.</Text>}
                    testId="story-symbol-secondary"
                  />
                </LinkRow>
              </Specimen>
            </Stack>
          </Section>
        </Gallery>
      );
    }),
};

export const TvVariations: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Symbol link — TradingView variants" note={`${FIXTURE_LABEL} · external link variants (hrefs only, no fetch, no in-app handler).`}>
        <Section title="Href-only text links" note="The ↗ icon opens the same TradingView chart as the text.">
          <Stack gap="sm">
            <Specimen label="NSE:NIFTY · icon opens the same TradingView chart" fill>
              <LinkRow caption="NSE:NIFTY · icon opens the same TradingView chart">
                <SymbolLink symbol="NIFTY" tvLink tvIcon showChart={false} showOptions={false} testId="story-symbol-tv" />
              </LinkRow>
            </Specimen>
            <Specimen label="NASDAQ:AAPL · US market tag in the external URL" fill>
              <LinkRow caption="NASDAQ:AAPL · US market tag in the external URL">
                <SymbolLink symbol="AAPL" market="NASDAQ" tvLink tvIcon showChart={false} showOptions={false} testId="story-symbol-tv-us" />
              </LinkRow>
            </Specimen>
            <Specimen label="BRK.B · explicit NYSE symbol override" fill>
              <LinkRow caption="BRK.B · explicit NYSE symbol override">
                <SymbolLink symbol="BRK.B" tvSymbol="NYSE:BRK.B" tvLink tvIcon showChart={false} showOptions={false} testId="story-symbol-tv-override" />
              </LinkRow>
            </Specimen>
            <Specimen label="Plain text · no external link or icons" fill>
              <LinkRow caption="NIFTY · plain text, no external link or icons">
                <SymbolLink symbol="NIFTY" tvLink={false} showChart={false} showOptions={false} testId="story-symbol-plain" />
              </LinkRow>
            </Specimen>
          </Stack>
        </Section>
      </Gallery>
    )),
};
