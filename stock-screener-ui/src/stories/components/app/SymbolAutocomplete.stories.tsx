import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import SymbolAutocomplete from "@/components/common/SymbolAutocomplete";
import type { SymbolResult } from "@/api/symbols";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "./StoryFrame";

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

function autocompleteStory(children: () => import("solid-js").JSX.Element) {
  const restore = stubSymbolSearch();
  return solidStory(() => {
    onCleanup(restore);
    return children();
  });
}

/**
 * Tall frame: the default list is portalled `fixed` below the field (up to
 * 240px), so the specimen band reserves room for it instead of letting the
 * canvas clip or the field sit at the fold.
 */
const FieldFrame = (props: { children: import("solid-js").JSX.Element }) => (
  <Box
    style={{
      height: "340px",
      padding: "12px 16px",
      "background-color": "var(--color-fin-surface-alt)",
      "border-radius": "4px",
    }}
  >
    {props.children}
  </Box>
);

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
        <DemoStack>
          <DemoPanel
            title="Symbol autocomplete · playground"
            detail={`${SNAPSHOT_LABEL} · type RELI or TATA, or focus for indices`}
            meta="debounce 250ms · commit on Enter / row click"
            testId="story-symbol-autocomplete-playground-frame"
          >
            <FieldFrame>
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
            </FieldFrame>
          </DemoPanel>
        </DemoStack>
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
      <DemoStack>
        <DemoPanel
          title="Symbol autocomplete · extra options"
          detail={`${SNAPSHOT_LABEL} · static NIFTY/BANKNIFTY ahead of search results`}
          meta="focus opens · TATA filters extras then appends TATASTEEL/TATAMOTORS"
          testId="story-symbol-autocomplete-extras-frame"
        >
          <FieldFrame>
            <Stack gap="md">
              <Stack gap="xs">
                <Text size="xs" c="secondary">
                  Empty field · extras ["NIFTY", "BANKNIFTY", "nifty"] dedupe to two rows on focus
                </Text>
                <SymbolAutocomplete
                  value=""
                  onChange={() => undefined}
                  extraOptions={["NIFTY", "BANKNIFTY", "nifty"]}
                  testid="story-symbol-extras-empty"
                />
              </Stack>
              <Stack gap="xs">
                <Text size="xs" c="secondary">
                  Prefilled TATA · extras ["NIFTY", "TATA"] filter to TATA, then search appends
                </Text>
                <SymbolAutocomplete
                  value="TATA"
                  onChange={() => undefined}
                  extraOptions={["NIFTY", "TATA"]}
                  testid="story-symbol-extras-tata"
                />
              </Stack>
            </Stack>
          </FieldFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

/** Labelled default, compact placeholder, and compact sm — the three field shapes in the test file. */
export const CompactAndSizes: Story = {
  render: () =>
    autocompleteStory(() => (
      <DemoStack>
        <DemoPanel
          title="Symbol autocomplete · compact and sizes"
          detail={`${SNAPSHOT_LABEL} · labelled xs, compact xs, compact sm`}
          meta="compact drops the label · sm is the 30px field"
          testId="story-symbol-autocomplete-sizes-frame"
        >
          <FieldFrame>
            <Stack gap="md">
              <Stack gap="xs">
                <Text size="xs" c="secondary">
                  Labelled · default xs height (24px), prefilled NETWEB as in the component test
                </Text>
                <SymbolAutocomplete
                  value="NETWEB"
                  onChange={() => undefined}
                  testid="story-symbol-labelled"
                />
              </Stack>
              <Stack gap="xs">
                <Text size="xs" c="secondary">
                  Compact · no label, “Index or F&O stock” placeholder names the combobox
                </Text>
                <SymbolAutocomplete
                  value="NIFTY"
                  onChange={() => undefined}
                  compact
                  testid="story-symbol-compact"
                />
              </Stack>
              <Stack gap="xs">
                <Text size="xs" c="secondary">
                  Compact sm · 30px field, same placeholder contract
                </Text>
                <SymbolAutocomplete
                  value=""
                  onChange={() => undefined}
                  compact
                  size="sm"
                  testid="story-symbol-compact-sm"
                />
              </Stack>
            </Stack>
          </FieldFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

/** Opt-out of the portal: an inline absolute list under the field (only safe without a clipping ancestor). */
export const InlineList: Story = {
  render: () =>
    autocompleteStory(() => (
      <DemoStack>
        <DemoPanel
          title="Symbol autocomplete · inline list"
          detail={`${SNAPSHOT_LABEL} · withinPortal={false}`}
          meta="absolute list · focus for NIFTY/BANKNIFTY"
          testId="story-symbol-autocomplete-inline-frame"
        >
          <FieldFrame>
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
          </FieldFrame>
        </DemoPanel>
      </DemoStack>
    )),
};
