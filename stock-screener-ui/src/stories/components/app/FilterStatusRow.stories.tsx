import type { JSX } from "solid-js";
import { createSignal, For } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Chip, Stack, Text } from "@/ui";
import {
  FilterStatusRow,
  FILTER_STATUS_ROW_ARIA_LABEL,
} from "@/components/common/FilterStatusRow";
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

const SAMPLE_LABEL = "active filters · sample screener data";
const FILTERS = ["Large cap", "Positive change", "NIFTY 500", "High volume", "RSI < 70", "F&O only"] as const;

type FilterStatusArgs = {
  hasFilters: boolean;
  placeholder: string;
  clearAllLabel: string;
};

const meta: Meta<FilterStatusArgs> = {
  title: "App/Components/FilterStatusRow",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "An always-mounted, fixed-height chip band from " +
          "src/components/common/FilterStatusRow.tsx. Chips stay on one line and scroll " +
          "horizontally, so applying a filter never shifts the table below it. The region is " +
          "labelled `" + FILTER_STATUS_ROW_ARIA_LABEL + "` and keyboard-scrollable; a right-edge " +
          "chevron appears only while more chips remain off-screen.",
      },
    },
  },
  args: {
    hasFilters: true,
    placeholder: "No filters",
    clearAllLabel: "Clear all",
  },
  argTypes: {
    hasFilters: { control: "boolean", description: "Swaps the muted placeholder for the chip strip." },
    placeholder: { control: "text", description: "Copy shown when no chip is active." },
    clearAllLabel: { control: "text", description: "Label of the optional clear-all button." },
  },
};
export default meta;
type Story = StoryObj<FilterStatusArgs>;

/** Each chip has a visible label; the row itself carries the aria label. */
export const Playground: Story = {
  render: (args) =>
    solidStory(() => {
      const [checked, setChecked] = createSignal<boolean[]>(FILTERS.map((_, i) => i < 2));
      const hasFilters = () => (args.hasFilters ? checked().some(Boolean) : false);
      const active = () => FILTERS.filter((_, i) => checked()[i]);
      return (
        <Gallery title="Filter status row — interactive" note={`${SAMPLE_LABEL} · toggle chips or clear all; the band height never shifts.`}>
          <Section title="Active filter band" note="Chips stay on one line and scroll horizontally inside a 520px toolbar band.">
            <Specimen label={`${active().length} of ${FILTERS.length} active`} fill>
              <Stack gap="sm">
                <div style={{ "max-width": "520px" }}>
                  <FilterStatusRow
                    testId="story-filter-status"
                    hasFilters={hasFilters()}
                    placeholder={args.placeholder}
                    onClearAll={() => setChecked(FILTERS.map(() => false))}
                    clearAllTestId="story-filter-clear"
                    clearAllLabel={args.clearAllLabel}
                  >
                    <For each={FILTERS}>
                      {(filter, index) => (
                        <Chip
                          label={filter}
                          size="xs"
                          checked={checked()[index()]}
                          onChange={(next) =>
                            setChecked((prev) => prev.map((value, i) => (i === index() ? next : value)))
                          }
                        />
                      )}
                    </For>
                  </FilterStatusRow>
                </div>
                <Text size="xs" c="secondary" aria-live="polite">
                  {`Active: ${active().join(", ") || "none"}`}
                </Text>
              </Stack>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

/** The placeholder keeps a stable 24px band height. */
export const EmptyPlaceholder: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Filter status row — placeholder" note={`${SAMPLE_LABEL} · no active chips.`}>
        <Section title="No filters applied" note="The muted placeholder keeps the same stable 24px band height as the chip strip.">
          <Specimen label="Placeholder band · 480px" fill>
            <div style={{ "max-width": "480px" }}>
              <FilterStatusRow
                testId="story-filter-empty"
                hasFilters={false}
                placeholder={args.placeholder}
                clearAllLabel={args.clearAllLabel}
              />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** A narrow band with many chips exercises the horizontal scroll affordance. */
export const OverflowScroll: Story = {
  render: () =>
    solidStory(() => {
      const [checked, setChecked] = createSignal<boolean[]>(FILTERS.map(() => true));
      const active = () => FILTERS.filter((_, i) => checked()[i]);
      return (
        <Gallery title="Filter status row — overflow" note={`${SAMPLE_LABEL} · all ${FILTERS.length} chips in a narrow band: scroll right to reach the last chip.`}>
          <Section title="Narrow band · horizontal scroll" note="A right-edge chevron appears only while more chips remain off-screen.">
            <Specimen label="320px band · keyboard-scrollable" fill>
              <Stack gap="sm">
                <div style={{ width: "320px" }}>
                  <FilterStatusRow
                    testId="story-filter-overflow"
                    hasFilters={active().length > 0}
                    onClearAll={() => setChecked(FILTERS.map(() => false))}
                    clearAllTestId="story-filter-overflow-clear"
                  >
                    <For each={FILTERS}>
                      {(filter, index) => (
                        <Chip
                          label={filter}
                          size="xs"
                          checked={checked()[index()]}
                          onChange={(next) =>
                            setChecked((prev) => prev.map((value, i) => (i === index() ? next : value)))
                          }
                        />
                      )}
                    </For>
                  </FilterStatusRow>
                </div>
                <Text size="xs" c="secondary" aria-live="polite">
                  {`Active: ${active().join(", ") || "none"}`}
                </Text>
              </Stack>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};
