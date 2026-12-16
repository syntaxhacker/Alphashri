import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup } from "solid-js";
import { Stack, Text } from "@/ui";
import SymbolAutocomplete from "@/components/common/SymbolAutocomplete";
import type { SymbolResult } from "@/api/symbols";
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

/**
 * Tall stage: the default list is portalled `fixed` below the field (up to
 * 240px), so the specimen reserves room for it instead of letting the canvas
 * clip the open menu or the field sit at the fold.
 */
function FieldStage(props: { height: number; children: JSX.Element }) {
  return <div style={{ height: `${props.height}px` }}>{props.children}</div>;
}

const SNAPSHOT_LABEL = "frozen symbol search · stubbed /api/symbols/search, no network";

// Catalogue pinned by SymbolAutocomplete.test.tsx / symbols.test.ts: the
// debounced search returns exactly these rows for RELI / TATA queries.
const SEARCH_CATALOGUE: readonly SymbolResult[] = [
  { symbol: "RELIANCE", name: "Reliance Industries" },
  { symbol: "TATASTEEL", name: "Tata Steel Limited" },
  { symbol: "TATAMOTORS", name: "Tata Motors Limited" },
];

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * SymbolAutocomplete debounces typed input (250ms) into
 * `searchSymbols(q, 10[, fnoOnly])`, which funnels through `fetchWithAuth`
 * (`/api/symbols/search?q=…&limit=10[&fno=true]`). Storybook cannot reuse the
 * test's `vi.mock("@/api/symbols")`, so these stories intercept only that one
 * path at the network boundary (FnoScreenerTab precedent) and delegate every
 * other URL to the real fetch. The stub stays installed for the story's
 * lifetime because the search fires on later typing, not on mount; it is
 * restored on cleanup. No request leaves the page.
 */
function stubSymbolSearch(): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/symbols/search")) return original(input, init);
    const query = new URL(url, window.location.origin).searchParams.get("q") ?? "";
    const needle = query.trim().toUpperCase();
    const results = needle
      ? SEARCH_CATALOGUE.filter(
          (row) =>
            row.symbol.toUpperCase().includes(needle) || row.name.toUpperCase().includes(needle),
        )
      : [];
    return Promise.resolve(jsonResponse({ results, query, total: results.length }));
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

function autocompleteStory(children: () => JSX.Element) {
  const restore = stubSymbolSearch();
  return solidStory(() => {
    onCleanup(restore);
    return children();
  });
}

type SymbolAutocompleteArgs = {
  value: string;
  label: string;
  width: number;
  compact: boolean;
  size: "xs" | "sm";
  fnoOnly: boolean;
};

const meta: Meta<SymbolAutocompleteArgs> = {
  title: "App/Components/SymbolAutocomplete",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared combobox symbol search from src/components/common/SymbolAutocomplete.tsx. " +
          "Typed input is debounced (250ms) into GET /api/symbols/search; static `extraOptions` " +
          "(index underlyings) render ahead of API results and dedupe case-insensitively. The open " +
          "list is a portalled fixed menu (Select pattern: role=combobox/listbox/option, clamped " +
          "arrows, Home/End, Enter commits the highlighted or first option, Escape closes). " +
          "These stories answer only the search path through a scoped window.fetch stub with the " +
          "test-pinned catalogue (RELIANCE, TATASTEEL, TATAMOTORS); `fnoOnly` still appends " +
          "&fno=true and the stub returns the same F&O catalogue.",
      },
    },
  },
  args: {
    value: "",
    label: "Symbol",
    width: 220,
    compact: false,
    size: "xs",
    fnoOnly: false,
  },
  argTypes: {
    value: {
      control: "text",
      description:
        "Initial committed symbol. Typing replaces it locally until Enter or a row click commits.",
    },
    label: {
      control: "text",
      description: "Floating label (also the combobox accessible name unless compact).",
    },
    width: {
      control: { type: "range", min: 160, max: 320, step: 20 },
      description: "Field width in px; the portalled list follows it.",
    },
    compact: {
      control: "boolean",
      description:
        "Drop the floating label; the field shows the “Index or F&O stock” placeholder instead.",
    },
    size: {
      control: "inline-radio",
      options: ["xs", "sm"],
      description: "Inner TextInput height step (xs 24px default, sm 30px).",
    },
    fnoOnly: {
      control: "boolean",
      description:
        "Restrict the search request to F&O symbols (&fno=true). The stub catalogue is F&O-only either way.",
    },
  },
};
export default meta;
type Story = StoryObj<SymbolAutocompleteArgs>;

export const Playground: Story = {
  render: (args) =>
    autocompleteStory(() => {
      const [committed, setCommitted] = createSignal(args.value);
      return (
        <Gallery title="Symbol autocomplete — playground" note={`${SNAPSHOT_LABEL} · type RELI or TATA, or focus for indices · debounce 250ms, commit on Enter / row click`}>
          <Section title="Interactive search field" note="Focus shows NIFTY/BANKNIFTY extras, then typed search results; the committed value echoes below the field.">
            <Specimen label={committed() ? `Committed symbol: ${committed()}` : "No symbol committed yet"} fill>
              <FieldStage height={340}>
                <Stack gap="xs">
                  <Text size="xs" c="secondary">
                    Interactive specimen · focus shows NIFTY/BANKNIFTY then typed search results; the
                    committed value echoes below.
                  </Text>
                  <SymbolAutocomplete
                    value={committed()}
                    onChange={setCommitted}
                    label={args.label}
                    width={args.width}
                    compact={args.compact}
                    size={args.size}
                    fnoOnly={args.fnoOnly}
                    extraOptions={["NIFTY", "BANKNIFTY"]}
                    testid="story-symbol-playground"
                  />
                  <Text size="xs" c="secondary" aria-live="polite">
                    {committed() ? `Committed symbol: ${committed()}` : "No symbol committed yet"}
                  </Text>
                </Stack>
              </FieldStage>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

/**
 * Test-pinned extras behaviour: an empty field lists the static choices
 * (case-insensitive dedupe keeps one NIFTY), and a prefilled query filters
 * the extras by substring before appending the stubbed API results.
 */
export const ExtraOptions: Story = {
  render: () =>
    autocompleteStory(() => (
      <Gallery title="Symbol autocomplete — extra options" note={`${SNAPSHOT_LABEL} · static NIFTY/BANKNIFTY ahead of search results`}>
        <Section title="Empty field — extras deduped" note="Extras [NIFTY, BANKNIFTY, nifty] dedupe case-insensitively to two rows on focus.">
          <Specimen label="Empty field · focus for the deduped extras" fill>
            <SymbolAutocomplete
              value=""
              onChange={() => undefined}
              extraOptions={["NIFTY", "BANKNIFTY", "nifty"]}
              testid="story-symbol-extras-empty"
            />
          </Specimen>
        </Section>
        <Section title="Prefilled TATA — extras filtered, results appended" note="Extras [NIFTY, TATA] filter to TATA by substring, then the search appends TATASTEEL / TATAMOTORS.">
          <Specimen label="Prefilled TATA · focus to open the list" fill>
            <SymbolAutocomplete
              value="TATA"
              onChange={() => undefined}
              extraOptions={["NIFTY", "TATA"]}
              testid="story-symbol-extras-tata"
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Labelled default, compact placeholder, and compact sm — the three field shapes in the test file. */
export const CompactAndSizes: Story = {
  render: () =>
    autocompleteStory(() => (
      <Gallery title="Symbol autocomplete — compact and sizes" note={`${SNAPSHOT_LABEL} · compact drops the label · sm is the 30px field`}>
        <Section title="Labelled field (xs)" note="Default xs height (24px), prefilled NETWEB as in the component test.">
          <Specimen label="Labelled · xs · NETWEB" fill>
            <SymbolAutocomplete
              value="NETWEB"
              onChange={() => undefined}
              testid="story-symbol-labelled"
            />
          </Specimen>
        </Section>
        <Section title="Compact field (xs)" note="No label — the “Index or F&O stock” placeholder names the combobox.">
          <Specimen label="Compact · xs · NIFTY" fill>
            <SymbolAutocomplete
              value="NIFTY"
              onChange={() => undefined}
              compact
              testid="story-symbol-compact"
            />
          </Specimen>
        </Section>
        <Section title="Compact field (sm)" note="30px field, same placeholder contract.">
          <Specimen label="Compact · sm · empty" fill>
            <SymbolAutocomplete
              value=""
              onChange={() => undefined}
              compact
              size="sm"
              testid="story-symbol-compact-sm"
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Opt-out of the portal: an inline absolute list under the field (only safe without a clipping ancestor). */
export const InlineList: Story = {
  render: () =>
    autocompleteStory(() => (
      <Gallery title="Symbol autocomplete — inline list" note={`${SNAPSHOT_LABEL} · withinPortal={false} · focus for NIFTY/BANKNIFTY`}>
        <Section title="Inline absolute list" note="The menu stays inside the field subtree; consumers behind overflow:hidden must keep the default portal.">
          <Specimen label="withinPortal={false} · focus to open" fill>
            <FieldStage height={340}>
              <Stack gap="xs">
                <Text size="xs" c="secondary">
                  Inline-list variant · the menu stays inside the field subtree; consumers behind
                  overflow:hidden must keep the default portal.
                </Text>
                <SymbolAutocomplete
                  value=""
                  onChange={() => undefined}
                  extraOptions={["NIFTY", "BANKNIFTY"]}
                  withinPortal={false}
                  testid="story-symbol-inline"
                />
              </Stack>
            </FieldStage>
          </Specimen>
        </Section>
      </Gallery>
    )),
};
