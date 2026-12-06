import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, Stack, Text } from "@/ui";
import { buildAppliedFilterChips } from "@/components/patterns/AppliedFilters";
import { FilterModal, type FilterModalModel } from "@/pages/patterns/page/FilterModal";
import type { PatternFilters } from "@/types/chartPatterns";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../../app/StoryFrame";
import { makeFilters, STORY_HITS, STORY_SUMMARY } from "../../patterns/fixtures";

const FIXTURE_LABEL = "accessor-stub draft model (mirrors FilterModal.layout.test) · rail driven by frozen filters/hits";

const meta: Meta = {
  title: "Containers/Patterns Pages/Filter Modal",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The staged-draft filter dialog: Modal chrome, scroll region with edge fade/cue, the real " +
          "PatternFilterRail in panel layout, and the Reset / staged-count / Cancel / Apply footer. The " +
          "model is a plain accessor stub fed frozen filters and hits — the same harness shape " +
          "FilterModal.layout.test builds — so opening and editing it fires no scan, image or store call; " +
          "footer actions write to a readout line and Cancel/Apply close the dialog via the local signal.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function makeModel(opts: {
  open: () => boolean;
  setOpen: (value: boolean | ((prev: boolean) => boolean)) => void;
  dirty: boolean;
  draftFilters: PatternFilters;
  onEvent: (message: string) => void;
}): FilterModalModel {
  const onEvent = opts.onEvent;
  return {
    filtersOpen: opts.open,
    setFiltersOpen: (value) => opts.setOpen(value),
    draftDirty: () => opts.dirty,
    patterns: () => [],
    filteredLatest: () => STORY_HITS,
    displaySummary: () => STORY_SUMMARY,
    draftFilters: () => opts.draftFilters,
    setDraftFilter: (key, value) => onEvent(`draft ${key}=${JSON.stringify(value)}`),
    resetDraft: () => onEvent("reset draft"),
    applyDraftPreset: () => onEvent("apply draft preset"),
    patternImages: () => ({}),
    scanReplay: () => onEvent("replay scan requested"),
    draftChipCount: () => buildAppliedFilterChips(opts.draftFilters, []).length,
    cancelDraft: () => {
      onEvent("cancel draft");
      opts.setOpen(false);
    },
    applyDraft: () => {
      onEvent("apply draft");
      opts.setOpen(false);
    },
  };
}

export const OpenClean: Story = {
  name: "FilterModal · open, clean draft",
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      const [msg, setMsg] = createSignal("no modal action yet");
      return (
        <DemoStack>
          <DemoPanel title="Filter modal · clean" detail={FIXTURE_LABEL} meta="title ‘Filters’ · footer shows the live result count" testId="story-filter-modal-clean-frame">
            <Stack gap="md">
              <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Reopen filters</Button>
              <Box style={{ height: "560px" }}>
                <FilterModal
                  model={makeModel({
                    open: () => open(),
                    setOpen: (v) => setOpen(v),
                    dirty: false,
                    draftFilters: makeFilters(),
                    onEvent: setMsg,
                  })}
                />
              </Box>
              <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const OpenDirty: Story = {
  name: "FilterModal · open, dirty draft",
  parameters: {
    docs: {
      description: {
        story:
          "Draft carries bullish + strong-quality filters: the title gains ‘· unsaved changes’, the footer " +
          "counts staged chips via the real chip builder, and Apply reads ‘Apply filters’ instead of ‘Done’.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      const [msg, setMsg] = createSignal("no modal action yet");
      return (
        <DemoStack>
          <DemoPanel title="Filter modal · dirty" detail={FIXTURE_LABEL} meta="staged-chip count · Apply filters closes locally" testId="story-filter-modal-dirty-frame">
            <Stack gap="md">
              <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Reopen filters</Button>
              <Box style={{ height: "560px" }}>
                <FilterModal
                  model={makeModel({
                    open: () => open(),
                    setOpen: (v) => setOpen(v),
                    dirty: true,
                    draftFilters: makeFilters({ direction: ["bullish"], quality: "strong" }),
                    onEvent: setMsg,
                  })}
                />
              </Box>
              <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
