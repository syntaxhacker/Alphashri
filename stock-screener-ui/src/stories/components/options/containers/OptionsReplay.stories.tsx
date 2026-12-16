import type { Meta, StoryObj } from "@storybook/html-vite";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { onCleanup } from "solid-js";
import { UIProvider } from "@/ui";
import { OptionsReplayPage } from "@/pages/options-replay/OptionsReplayPage";
import { ReplayPanel } from "@/pages/options-replay/ReplayPanel";
import { resetOptionsPaper, setPendingOrder } from "@/state/optionsPaper";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";
import { pendingOrder, seedReplay } from "../workspace/workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Containers/OptionsReplay",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Options replay route chrome and ReplayPanel's states. Empty: the paper store is reset to its " +
          "fresh default (pendingOrder null, exactly as ReplayPanel.test.tsx's resetOptionsPaper does) so " +
          "loadReplay itself returns before any request; the page's launcher sessions lookup is stubbed " +
          "to an empty list. Loaded: a matching pending preview + recorded replay are " +
          "seeded in the store, so loadReplayNow takes its cached-preview branch and paints without a " +
          "request (the ReplayWorkspace loaded-story mechanism). Error: only the pending order is seeded " +
          "and every /api/options-paper/* path is stubbed to 503 — no API path ever reaches the network. " +
          "Both surfaces need a real MemoryRouter: the page reads params/search params and the panel calls " +
          "useNavigate (route /options/replay in App.tsx).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function replayHistory() {
  const history = createMemoryHistory();
  history.set({ value: "/options/replay", replace: true });
  return history;
}

/**
 * Answer every options-paper API path with the given status; delegate non-API only.
 * The API base is absolute in the built catalog (VITE_API_BASE_URL), so the
 * `/api/` substring check is what keeps every story off the live network —
 * including the launcher's sessions lookup on OptionsReplayPage, which fires
 * even with no structure seeded.
 */
function stubPaperApi(status: number): () => void {
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/options-paper/replay/sessions")) {
      return new Response(JSON.stringify(status === 200 ? [] : { detail: "Replay unavailable in this frozen snapshot" }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/options-paper/")) {
      return new Response(JSON.stringify({ detail: "Replay unavailable in this frozen snapshot" }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/")) {
      return new Response(JSON.stringify({ detail: "No API in stories — fetch stubbed" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    return original.call(window, input, init);
  }) as typeof fetch;
  return () => {
    window.fetch = original;
  };
}

function PanelFrame(props: { label: string; detail: string; children: import("solid-js").JSX.Element }) {
  return (
    <UIProvider>
      <DemoStack width={1280}>
        <Specimen label={props.label} detail={props.detail}>
          <MemoryRouter history={replayHistory()}>
            <Route path="/options/replay" component={() => props.children} />
          </MemoryRouter>
        </Specimen>
      </DemoStack>
    </UIProvider>
  );
}

export const PageEmptyState: Story = {
  name: "OptionsReplayPage · no structure (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "Header + ReplayPanel empty state at page width; no pending order, and the launcher's sessions lookup is stubbed to an empty list (200 []) so no live request is made — the panel reads “No recorded replay sessions yet.”",
      },
    },
  },
  render: () => {
    resetOptionsPaper();
    const restore = stubPaperApi(200);
    return solidStory(() => {
      onCleanup(restore);
      return (
        <PanelFrame label="OptionsReplayPage at /options/replay" detail="Header + ReplayPanel empty state">
          <OptionsReplayPage />
        </PanelFrame>
      );
    });
  },
};

export const PanelEmptyState: Story = {
  name: "ReplayPanel · no structure",
  parameters: {
    docs: {
      description: {
        story:
          "Direct panel, no positionId / pending order, enableLauncher off: the session-lookup resource stays idle and the empty state is the designed landing. The same stub guards every API path.",
      },
    },
  },
  render: () => {
    resetOptionsPaper();
    const restore = stubPaperApi(200);
    return solidStory(() => {
      onCleanup(restore);
      return (
        <PanelFrame label="ReplayPanel · direct" detail="No structure seeded">
          <ReplayPanel positionId={null} enableLauncher={false} />
        </PanelFrame>
      );
    });
  },
};

export const PanelLoadedState: Story = {
  name: "ReplayPanel · loaded frames (seeded, no fetch)",
  parameters: {
    docs: {
      description: {
        story:
          "Matching pending preview + recorded frames seeded in the store (NIFTY bear put spread, 09:47–11:47 IST, net +₹2,940): the panel paints from the seeded replay and issues no request — the fetch stub is belt-and-braces.",
      },
    },
  },
  render: () => {
    seedReplay(true);
    const restore = stubPaperApi(404);
    return solidStory(() => {
      onCleanup(restore);
      return (
        <PanelFrame label="ReplayPanel · loaded" detail="Seeded preview + replay frames">
          <ReplayPanel positionId={null} enableLauncher={false} />
        </PanelFrame>
      );
    });
  },
};

export const PanelErrorState: Story = {
  name: "ReplayPanel · load error (stubbed 503)",
  parameters: {
    docs: {
      description: {
        story:
          "Pending order seeded without a cached replay; every options-paper path answers 503 through the stub, so the preview load fails into the panel's error state. No live request is made.",
      },
    },
  },
  render: () => {
    resetOptionsPaper();
    setPendingOrder(pendingOrder());
    const restore = stubPaperApi(503);
    return solidStory(() => {
      onCleanup(restore);
      return (
        <PanelFrame label="ReplayPanel · error" detail="Stubbed 503 preview load">
          <ReplayPanel positionId={null} enableLauncher={false} />
        </PanelFrame>
      );
    });
  },
};
