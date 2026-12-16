import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box } from "@/ui";
import { OptionsDockPanel } from "@/components/options-dock/OptionsDockPanel";
import { DOCK_W, NARROW, Specimen } from "../workspace/workspaceStoryFixtures";
import {
  dockLegsForExpiry,
  primeDockCaches,
  renderWithDockStub,
  seedDock,
  withNarrowMatchMedia,
} from "./dockStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dock/OptionsDockPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The composed dock over the real options-dock store: frozen NIFTY chain (17 strikes, 50-point " +
          "step, spot 24,150, ATM IV 15, as of 2026-11-20 09:45 IST), expiry 2026-12-24 (34d). The store " +
          "is seeded directly and both single-flight caches are primed, so mounting issues no listing, " +
          "chain or analytics request; the panel's once-per-session underlyings catalogue fetch for the " +
          "header switcher is answered by a scoped stub (NIFTY/BANKNIFTY/FINNIFTY rows), so no request " +
          "leaves the page. Frame is the real dock rail: 576px wide (clamp(480px, 36vw, " +
          "620px) at a 1600px viewport, SymbolDockProvider) and 900px tall (the rail fills the " +
          "952px below the 48px app header at a 1000px viewport; 900px keeps the payoff footer " +
          "inside the capture); the narrow story forces the <640px chain branch at 390px. The " +
          "panel's expiry label and T read its own clock, so they follow the real date rather " +
          "than the frozen frame.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function DockSurface(props: { width: number; height: number }) {
  return (
    <Specimen width={props.width} height={props.height}>
      <Box className="flex h-full min-h-0 flex-col">
        <OptionsDockPanel />
      </Box>
    </Specimen>
  );
}

export const LoadedWithLegs: Story = {
  name: "Dock · loaded with legs",
  parameters: {
    docs: {
      description: {
        story:
          "Bear put spread legs (buy PE 24,200 @168, sell PE 24,000 @72): chain, summary, strategy, " +
          "legs, paper order band and payoff band all paint from the one seeded frame.",
      },
    },
  },
  render: () => {
    seedDock({ legs: dockLegsForExpiry() });
    primeDockCaches();
    return renderWithDockStub(() => <DockSurface width={DOCK_W} height={900} />);
  },
};

export const LoadedNoLegs: Story = {
  name: "Dock · loaded, no legs",
  parameters: {
    docs: {
      description: {
        story:
          "Chain paints and the analytics strip stays reachable with zero legs; the PAYOFF tab shows " +
          "its placeholder until a leg is added. Clicking a chain price adds a leg (buy, shift-click sell).",
      },
    },
  },
  render: () => {
    seedDock({ legs: [] });
    primeDockCaches();
    return renderWithDockStub(() => <DockSurface width={DOCK_W} height={900} />);
  },
};

export const Narrow390: Story = {
  name: "Dock · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "Under a forced max-width:639px matchMedia the chain collapses to one side with the CE/PE " +
          "toggle; the strip keeps only SUP/RES level chips.",
      },
    },
  },
  render: () => {
    seedDock({ legs: [] });
    primeDockCaches();
    return withNarrowMatchMedia(() => renderWithDockStub(() => <DockSurface width={NARROW} height={780} />));
  },
};

export const Loading: Story = {
  name: "Dock · loading",
  parameters: {
    docs: { description: { story: "Symbol known, no frame yet: header skeleton and the loading line." } },
  },
  render: () => {
    seedDock({ status: "loading", withChain: false });
    return renderWithDockStub(() => <DockSurface width={DOCK_W} height={640} />);
  },
};

export const Empty: Story = {
  name: "Dock · empty",
  parameters: {
    docs: { description: { story: "The listing returned no options: the shared empty slot names the symbol." } },
  },
  render: () => {
    seedDock({ status: "empty", withChain: false });
    return renderWithDockStub(() => <DockSurface width={DOCK_W} height={640} />);
  },
};

export const ErrorAuth: Story = {
  name: "Dock · error (auth)",
  parameters: {
    docs: {
      description: {
        story: "A typed auth failure replaces the body and asks for an Upstox reconnect, with Retry.",
      },
    },
  },
  render: () => {
    seedDock({ status: "error", withChain: false, error: { kind: "auth", message: "Upstox session expired" } });
    return renderWithDockStub(() => <DockSurface width={DOCK_W} height={640} />);
  },
};
