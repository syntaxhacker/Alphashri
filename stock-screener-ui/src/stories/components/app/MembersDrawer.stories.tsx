import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button, Group, Stack, Text } from "@/ui";
import { MembersDrawer, type MembersDrawerTestIds } from "@/components/common/MembersDrawer";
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

const MEMBERS = [
  "NIFTY",
  "BANKNIFTY",
  "RELIANCE",
  "HDFCBANK",
  "ICICIBANK",
  "TCS",
  "INFY",
  "SBIN",
] as const;

const IDS: MembersDrawerTestIds = {
  drawer: "story-members-drawer",
  close: "story-members-close",
  search: "story-members-search",
  error: "story-members-error",
  row: (symbol) => `story-members-row-${symbol}`,
  tv: (symbol) => `story-members-tv-${symbol}`,
  chart: (symbol) => `story-members-chart-${symbol}`,
};

type DrawerArgs = {
  state: "populated" | "loading" | "empty" | "error";
  query: string;
};

const meta: Meta<DrawerArgs> = {
  title: "App/Components/MembersDrawer",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared right-edge members drawer from src/components/common/MembersDrawer.tsx. " +
          "The caller owns filtering and fetch state; the drawer only renders what it is given. " +
          "Each row links to TradingView and to the in-app chart. Loading, empty and error are " +
          "distinct states, so a failed request never reads as an empty watchlist.",
      },
    },
  },
  args: { state: "populated", query: "" },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["populated", "loading", "empty", "error"],
      description: "Which caller-supplied result state the drawer renders.",
    },
    query: { control: "text", description: "Initial filter text; the drawer filters the list it receives." },
  },
};
export default meta;
type Story = StoryObj<DrawerArgs>;

const HEADINGS: Record<DrawerArgs["state"], { title: string; note: string }> = {
  populated: {
    title: "Members drawer — populated",
    note: "Filter a constituent list in the drawer, then open a member's chart or TradingView page.",
  },
  loading: {
    title: "Members drawer — loading",
    note: "A slow request keeps the spinner visible instead of flashing an empty list.",
  },
  empty: {
    title: "Members drawer — no matches",
    note: "A filter with no hits uses the caller's empty copy.",
  },
  error: {
    title: "Members drawer — load error",
    note: "A failed request is an error, not an empty watchlist.",
  },
};

const renderDrawer = (args: DrawerArgs) =>
  solidStory(() => {
    const [open, setOpen] = createSignal(true);
    const [query, setQuery] = createSignal(args.query);
    const matches = () =>
      MEMBERS.filter((symbol) => symbol.toLowerCase().includes(query().trim().toLowerCase()));
    const shown = () => (args.state === "populated" ? [...matches()] : []);
    const error = () =>
      args.state === "error" ? "Couldn't load the watchlist. Check your connection and try again." : null;
    const heading = HEADINGS[args.state];

    return (
      <>
        <Gallery title={heading.title} note={`${heading.note} · 8 NSE constituents`}>
          <Section title="Caller-owned list" note="The story filters a fixed constituent list; the drawer renders the result. The drawer opens on the right — close it and use the button to reopen.">
            <Specimen label={`State: ${args.state} · ${matches().length} of ${MEMBERS.length} members match the current filter`} fill>
              <Group gap="sm" wrap="wrap">
                <Button size="sm" onClick={() => setOpen(true)}>Open members drawer</Button>
                <Text size="xs" c="dimmed">
                  {matches().length} of {MEMBERS.length} members match the current filter.
                </Text>
              </Group>
            </Specimen>
          </Section>
        </Gallery>
        <MembersDrawer
          open={open()}
          onClose={() => setOpen(false)}
          title="NIFTY 50 members"
          subtitle="Index constituents · NSE"
          description="Prices refresh during market hours. Pick a member to open its chart."
          symbols={shown()}
          loading={args.state === "loading"}
          error={error()}
          emptyNote={args.state === "error" ? undefined : "No members in this watchlist"}
          query={query()}
          onQueryChange={(value) => setQuery(value)}
          searchPlaceholder="Filter members"
          closeLabel="Close members drawer"
          ids={IDS}
          width={360}
          gridMin={132}
          footerLeft={<Text size="xs" c="dimmed">{`${shown().length} members shown`}</Text>}
          footerRight={<Text size="xs" c="dimmed">NSE · equities</Text>}
        />
      </>
    );
  });

export const Populated: Story = {
  render: (args) => renderDrawer({ ...args, state: "populated" }),
};

/** A slow request keeps the spinner visible instead of flashing an empty list. */
export const Loading: Story = {
  render: (args) => renderDrawer({ ...args, state: "loading" }),
};

/** A filter with no hits uses the caller's empty copy. */
export const NoMatches: Story = {
  render: (args) => renderDrawer({ ...args, state: "empty", query: "ADANI" }),
};

/** A failed request is an error, not an empty watchlist. */
export const LoadError: Story = {
  render: (args) => renderDrawer({ ...args, state: "error" }),
};
