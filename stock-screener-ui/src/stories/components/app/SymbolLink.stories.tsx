import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { SymbolLink } from "@/components/common/SymbolLink";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "./StoryFrame";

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
const LinkRow = (props: { caption: string; children: import("solid-js").JSX.Element }) => (
  <Box
    className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
    style={{ padding: "8px 12px", "background-color": "var(--color-fin-surface-alt)", "border-radius": "4px" }}
  >
    <Box className="w-fit max-w-full">{props.children}</Box>
    <Text size="xs" c="secondary">{props.caption}</Text>
  </Box>
);

export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Symbol link · playground"
          detail={FIXTURE_LABEL}
          meta={`${args.symbol} · size ${args.size}`}
          testId="story-symbol-playground-frame"
        >
          <Stack gap="xs">
            <Text size="xs" c="secondary">Static specimen · link targets only; no in-app symbol dock is wired in this story.</Text>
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
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

/** Explicit in-app handler keeps all actions local and observable. */
export const ActionVariations: Story = {
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("none");
      const act = (action: string) => (symbol: string) => setLast(`${action}:${symbol}`);
      return (
        <DemoStack>
          <DemoPanel
            title="Symbol link · action variations"
            detail={`${FIXTURE_LABEL} · local symbol actions`}
            testId="story-symbol-actions-frame"
          >
            <Specimen label="Local handlers" detail="Actions stay local; the app-wide dock is inert in Storybook.">
              <Stack gap="xs">
                <Text size="xs" c="secondary" aria-live="polite" style={{ "margin-bottom": "4px" }}>
                  {last() === "none" ? "No symbol action yet · click a glyph or symbol to record one" : `Last action: ${last()} · handled locally`}
                </Text>
                <LinkRow caption="Chart glyph → local chart handler">
                  <SymbolLink symbol="NIFTY" onOpen={act("chart")} showOptions={false} testId="story-symbol-chart" />
                </LinkRow>
                <LinkRow caption="Copy glyph + chart → local clipboard and chart handlers">
                  <SymbolLink symbol="RELIANCE" onOpen={act("chart")} showCopy showOptions={false} testId="story-symbol-copy" />
                </LinkRow>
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
              </Stack>
            </Specimen>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const TvVariations: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Symbol link · TradingView variants"
          detail={`${FIXTURE_LABEL} · external link variants (hrefs only, no fetch)`}
          testId="story-symbol-tv-frame"
        >
          <Stack gap="xs">
            <Text size="xs" c="secondary">Static specimen · four href-only text links; no fetch and no in-app handler.</Text>
            <LinkRow caption="NSE:NIFTY · icon opens the same TradingView chart">
              <SymbolLink symbol="NIFTY" tvLink tvIcon showChart={false} showOptions={false} testId="story-symbol-tv" />
            </LinkRow>
            <LinkRow caption="NASDAQ:AAPL · US market tag in the external URL">
              <SymbolLink symbol="AAPL" market="NASDAQ" tvLink tvIcon showChart={false} showOptions={false} testId="story-symbol-tv-us" />
            </LinkRow>
            <LinkRow caption="BRK.B · explicit NYSE symbol override">
              <SymbolLink symbol="BRK.B" tvSymbol="NYSE:BRK.B" tvLink tvIcon showChart={false} showOptions={false} testId="story-symbol-tv-override" />
            </LinkRow>
            <LinkRow caption="NIFTY · plain text, no external link or icons">
              <SymbolLink symbol="NIFTY" tvLink={false} showChart={false} showOptions={false} testId="story-symbol-plain" />
            </LinkRow>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
