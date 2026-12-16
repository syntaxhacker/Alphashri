import type { JSX } from "solid-js";
import { createSignal, Show } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button, Group, Stack, Text } from "@/ui";
import {
  EmptyCompact,
  EmptyState,
  ErrorAlert,
  InlineLoader,
  type EmptyStateKind,
  type EmptyStateTone,
} from "@/components/common/states";
import { TableEmptyState } from "@/components/common/TableEmptyState";
import { TableLoadingState } from "@/components/common/TableLoadingState";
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

const FIXTURE_LABEL = "frozen feed states · 2026-11-20 09:15 IST";

type StatesArgs = {
  emptyKind: EmptyStateKind;
  layout: "stack" | "row";
  title: string;
  description: string;
  hint: string;
  tone: EmptyStateTone;
  showSpinner: boolean;
};

const meta: Meta<StatesArgs> = {
  title: "App/Components/States",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Shared empty / error / loading primitives from src/components/common/states.tsx and " +
          "the two table state wrappers. The three emptinesses are deliberately distinct: " +
          "no-data (nothing recorded), market-closed (expected) and failed (retryable). " +
          "`layout=\"row\"` is the dense one-line rail band; `stack` is the centred panel card.",
      },
    },
  },
  args: {
    emptyKind: "no-data",
    layout: "stack",
    title: "Nothing recorded",
    description: "The recorder was not running for this session",
    hint: "Next capture: 09:15 IST",
    tone: "muted",
    showSpinner: true,
  },
  argTypes: {
    emptyKind: {
      control: "select",
      options: ["no-data", "market-closed", "failed"],
      description: "Fixes tone, glyph and default copy for the three kinds of emptiness.",
    },
    layout: { control: "inline-radio", options: ["stack", "row"], description: "Centred card vs dense rail band." },
    title: { control: "text", description: "Primary explanation line." },
    description: { control: "text", description: "One flowing secondary line." },
    hint: { control: "text", description: "Optional muted footnote about cadence or next step." },
    tone: {
      control: "select",
      options: ["muted", "info", "warning", "error"],
      description: "Ink for the glyph tile; the copy stays at AA contrast.",
    },
    showSpinner: { control: "boolean", description: "InlineLoader spinner visibility." },
  },
};
export default meta;
type Story = StoryObj<StatesArgs>;

/** Controls bind to the real EmptyState props. */
export const EmptyPlayground: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="States — empty playground" note={`${FIXTURE_LABEL} · ${args.emptyKind} · ${args.layout} · ${args.tone}`}>
        <Section title="Empty state" note="The controls above drive kind, layout, copy and glyph tone.">
          <Specimen label={`${args.emptyKind} · ${args.layout} · ${args.tone}`} fill>
            <EmptyState
              kind={args.emptyKind}
              layout={args.layout}
              title={args.title}
              description={args.description}
              hint={args.hint}
              tone={args.tone}
              data-testid="story-empty-playground"
              descriptionTestId="story-empty-description"
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const ThreeKinds: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="States — three kinds of emptiness" note={`${FIXTURE_LABEL} · each kind carries its own tone and glyph.`}>
        <Section title="No data" note="Nothing was recorded for this session — the hint says when capture resumes.">
          <Specimen label="no-data" fill>
            <EmptyState kind="no-data" hint="No session capture is available" />
          </Specimen>
        </Section>
        <Section title="Market closed" note="Expected emptiness — the kind's own description already states when recording resumes, so no hint is added.">
          <Specimen label="market-closed" fill>
            <EmptyState kind="market-closed" />
          </Specimen>
        </Section>
        <Section title="Failed" note="A retryable failure — distinct copy so a dead feed never reads as an empty session.">
          <Specimen label="failed" fill>
            <EmptyState kind="failed" hint="Retry once before raising a ticket" />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const RowLayout: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="States — row layout" note={`${FIXTURE_LABEL} · fixed-height rail bands for dense panels.`}>
        <Section title="Rail bands" note="The one-line row layout: glyph, title, description and hint on a single band.">
          <Specimen label="closed · no-data · failed" fill>
            <Stack gap="xs">
              <EmptyState kind="market-closed" layout="row" data-testid="story-row-closed" />
              <EmptyState kind="no-data" layout="row" hint="Recorder off" data-testid="story-row-nodata" />
              <EmptyState kind="failed" layout="row" hint="Feed unavailable" data-testid="story-row-failed" />
            </Stack>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Retry is a real callback; no timers or random state. */
export const ErrorAndRetry: Story = {
  render: () =>
    solidStory(() => {
      const [failed, setFailed] = createSignal(true);
      const [attempts, setAttempts] = createSignal(0);
      const retry = () => {
        setAttempts((n) => n + 1);
        setFailed(false);
      };
      return (
        <Gallery title="States — error and retry" note={FIXTURE_LABEL}>
          <Section title="Feed unavailable" note="Retry is a real callback: it records the attempt and swaps the alert for the reloaded message.">
            <Specimen label={`${attempts()} manual retr${attempts() === 1 ? "y" : "ies"} so far`} fill>
              <Show
                when={failed()}
                fallback={
                  <Text size="sm" c="success" aria-live="polite">
                    {`Feed reloaded after ${attempts()} manual retr${attempts() === 1 ? "y" : "ies"}.`}
                  </Text>
                }
              >
                <ErrorAlert
                  title="Feed unavailable"
                  message="The market data feed could not be loaded."
                  withRetry
                  onRetry={retry}
                  onClose={() => setFailed(false)}
                  data-testid="story-error-alert"
                />
              </Show>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

export const Loading: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="States — loading" note={`${FIXTURE_LABEL} · spinner ${args.showSpinner ? "on" : "off"} · 3 variants`}>
        <Section title="Inline loader" note="Bare inline spinner with a frozen message.">
          <Specimen label="Loading option chain" fill>
            <InlineLoader data-testid="story-inline-loader" message="Loading option chain" showSpinner={args.showSpinner} />
          </Specimen>
        </Section>
        <Section title="Table loading wrapper" note="Centred in a table body so the header stays put while rows load.">
          <Specimen label="Loading paper positions" fill>
            <TableLoadingState message="Loading paper positions" showSpinner={args.showSpinner} />
          </Specimen>
        </Section>
        <Section title="Custom loading slot" note="Spinner suppressed; the caller supplies the copy.">
          <Specimen label="Reading the last saved quotes…" fill>
            <TableLoadingState showSpinner={false}>
              <Text size="xs" c="secondary">Fetching the latest snapshot…</Text>
            </TableLoadingState>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const TableStates: Story = {
  render: () =>
    solidStory(() => {
      const [filtersCleared, setFiltersCleared] = createSignal(false);
      const [createdLayout, setCreatedLayout] = createSignal<string | null>(null);
      return (
        <Gallery title="States — table wrappers" note={FIXTURE_LABEL}>
          <Section title="Table empty state" note={filtersCleared() ? "Filters cleared · 8 rows match." : "Reset filters restores the matching rows."}>
            <Specimen label="No rows for this filter" fill>
              <Show
                when={filtersCleared()}
                fallback={
                  <TableEmptyState
                    message="No rows for this filter"
                    icon={<span aria-hidden="true">○</span>}
                    action={
                      <div class="w-fit">
                        <Button size="xs" aria-label="Reset filters" onClick={() => setFiltersCleared(true)}>
                          Reset filters
                        </Button>
                      </div>
                    }
                  />
                }
              >
                <Stack gap="xs">
                  <Text size="xs" c="success" data-testid="story-reset-filters-result" aria-live="polite">
                    Filters cleared · 8 rows match.
                  </Text>
                  <div class="w-fit">
                    <Button size="xs" aria-label="Reapply filter" onClick={() => setFiltersCleared(false)}>
                      Reapply filter
                    </Button>
                  </div>
                </Stack>
              </Show>
            </Specimen>
          </Section>
          <Section title="Compact empty state" note="For a small panel body with no room for the full EmptyState card.">
            <Specimen label="No strikes in range" fill>
              <EmptyCompact
                title="No strikes in range"
                description="Widen the strike band or pick another expiry"
                emoji="○"
                data-testid="story-empty-compact"
              />
            </Specimen>
          </Section>
          <Section title="Optional recovery action" note="Create saves a named layout and swaps the hint — the recovery is a real local callback.">
            <Specimen label={createdLayout() ? "Layout saved" : "No saved layout"} fill>
              <Stack gap="xs">
                <Group gap="sm" align="center">
                  <Text size="xs" c="secondary">Recovery action is optional:</Text>
                  <EmptyState
                    layout="row"
                    title={createdLayout() ? "Layout saved" : "No saved layout"}
                    hint={createdLayout() ? `${createdLayout()} is ready to use` : undefined}
                    action={
                      !createdLayout() ? (
                        <Button size="xs" className="ml-2" aria-label="Create layout" onClick={() => setCreatedLayout("Untitled layout")}>
                          Create
                        </Button>
                      ) : undefined
                    }
                  />
                </Group>
                <Show when={createdLayout()}>
                  <Text size="xs" c="success" data-testid="story-created-layout-result" aria-live="polite">
                    {`${createdLayout()} saved. You can reopen it from this panel.`}
                  </Text>
                </Show>
              </Stack>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};
