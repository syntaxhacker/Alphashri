import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { OptionChainGrid } from "@/components/options/workspace/common/OptionChainGrid";
import { LegEditor } from "@/components/options/workspace/common/LegEditor";
import { StrategyPicker } from "@/components/options/workspace/common/StrategyPicker";
import { RiskStrip } from "@/components/options/workspace/build/RiskStrip";
import { OptionsWorkspaceShell } from "@/components/options/workspace/shell/OptionsWorkspaceShell";
import type { OptionsView } from "@/components/options/workspace/shell/WorkspaceViewTabs";
import { WorkspaceToolbar } from "@/components/options/workspace/shell/WorkspaceToolbar";
import { solidStory } from "@/stories/solidStory";
import {
  ActionReadout,
  chainGridRows,
  WS_PAGE_W,
  greeksByLeg,
  LEG_EXPIRIES,
  LEG_STRIKES,
  NARROW,
  Specimen,
  strategyChainRows,
  strategyPickerFixture,
  legEditorFixture,
  bearPutLegs,
  WS_AS_OF,
  WS_EXPIRY,
  WS_LOT,
  WS_SPOT,
  WS_SYMBOL,
  workspaceStore,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/OptionsWorkspaceShell",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Four-slot workspace frame: sticky toolbar, view tabs, a three-column content grid and a bottom band. " +
          "Fixture is NIFTY 24,150 as of 2026-11-20 09:15 IST, expiry 2026-11-26; premiums are ₹ per unit × 75 lot. " +
          "View is a local signal — no URL, router or storage writes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function ShellFrame() {
  const [view, setView] = createSignal<OptionsView>("build");
  const [selected, setSelected] = createSignal(24200);
  const store = workspaceStore();
  const picker = strategyPickerFixture();
  const editor = legEditorFixture(bearPutLegs());
  return (
    <OptionsWorkspaceShell
      view={view()}
      onViewChange={setView}
      toolbar={<WorkspaceToolbar symbol={WS_SYMBOL} spot={WS_SPOT} asOf={WS_AS_OF} expiry={WS_EXPIRY} status="snapshot" />}
      leftRail={<StrategyPicker store={picker.store} symbol={WS_SYMBOL} expiry={WS_EXPIRY} spot={WS_SPOT} rows={strategyChainRows()} lotSize={WS_LOT} />}
      center={
        <OptionChainGrid
          rows={chainGridRows()}
          spot={WS_SPOT}
          selectedStrike={selected()}
          onPick={(strike) => setSelected(strike)}
        />
      }
      right={<LegEditor store={editor.store} legs={editor.legs()} symbol={WS_SYMBOL} expiry={WS_EXPIRY} spot={WS_SPOT} strikes={LEG_STRIKES} expiries={LEG_EXPIRIES} lotSize={WS_LOT} />}
      bottom={<RiskStrip store={store} spot={WS_SPOT} iv={0.15} asOf={WS_AS_OF} greeksByLeg={greeksByLeg} />}
    />
  );
}

export const Desktop1600: Story = {
  name: "Shell · desktop (page width)",
  parameters: {
    docs: {
      description: { story: "Full four-slot frame at the shell's 1440px max width; flat-vol 15%, DTE 6d, r=0 risk cells." },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_PAGE_W} height={900}>
        <ShellFrame />
      </Specimen>
    )),
};

export const Narrow390: Story = {
  name: "Shell · narrow 390",
  parameters: {
    docs: {
      description: { story: "Same slots at 390px; the content grid stacks and the bottom band wraps." },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={844}>
        <ShellFrame />
      </Specimen>
    )),
};

export const Placeholders: Story = {
  name: "Shell · empty slots",
  parameters: {
    docs: {
      description: { story: "Frame skeleton with empty slots; no fixtures, no model inputs." },
    },
  },
  render: () =>
    solidStory(() => {
      const [view, setView] = createSignal<OptionsView>("build");
      return (
        <Specimen width={WS_PAGE_W} height={420}>
          <OptionsWorkspaceShell
            view={view()}
            onViewChange={setView}
            toolbar={<WorkspaceToolbar symbol={WS_SYMBOL} />}
            center={<ActionReadout value="center slot" />}
          />
        </Specimen>
      );
    }),
};
