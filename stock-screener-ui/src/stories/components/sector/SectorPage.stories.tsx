import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup } from "solid-js";
import { Box, Text } from "@/ui";
import { SectorPage } from "@/components/sector/SectorPage";
import { SymbolDockContext } from "@/components/common/symbolDockContext";
import { solidStory } from "@/stories/solidStory";
import { SectorFrame, SectorSection } from "./SectorFrame";
import {
  SECTOR_HEATMAP_RESPONSE,
  SECTOR_PAGE_RESPONSE,
  SECTOR_SNAPSHOT_LABEL,
} from "./fixtures";

/**
 * SectorPage.test.tsx mocks @/api/sector and @/api/heatmap at the module
 * boundary and wraps the page in a recording SymbolDockContext. Storybook
 * cannot reuse vi.mock, so these stories intercept only the two public paths
 * the page fetches on mount (/api/sector?market=…, /api/heatmap/pe?…) at the
 * network boundary (the AgriPage/ThemeBoard precedent), restore fetch on
 * cleanup, let the real ECharts treemap draw, and record dock opens in a
 * readout instead of navigating. SymbolDockContext's default is inert, so
 * the provider here only proves the click wiring.
 */
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type SectorScenario = "loaded" | "loading" | "error" | "empty";

function stubSectorFetch(scenario: SectorScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/sector")) {
      if (scenario === "loading") return new Promise<Response>(() => {});
      if (scenario === "error") return Promise.resolve(jsonResponse({ detail: "upstream unavailable" }, 500));
      if (scenario === "empty") {
        return Promise.resolve(jsonResponse({ ...SECTOR_PAGE_RESPONSE, sectors: [], top_stock_movers: [] }));
      }
      return Promise.resolve(jsonResponse(SECTOR_PAGE_RESPONSE));
    }
    if (url.includes("/api/heatmap/pe")) return Promise.resolve(jsonResponse(SECTOR_HEATMAP_RESPONSE));
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Sector/SectorPage",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "The composed sector route page (src/components/sector/SectorPage.tsx) at 1600px wide in " +
          "a 980px stage — header, section nav, overview dashboard (top/weakest cards, alerts, interval " +
          "movers, sector treemap) on the real components. SectorPage.test.tsx mocks @/api/sector and " +
          "@/api/heatmap and records dock opens; these stories reuse those frozen payload shapes from " +
          "./fixtures.ts and answer the same two paths through a scoped window.fetch stub, so market " +
          "switch, refresh, dashboard table/visual toggle and Retry stay wired. Stock-layer heatmap " +
          "fetch (/api/heatmap/pe) is answered too, for the layer toggle. Polling is market-gated in " +
          "the page itself and the stub is removed on cleanup.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function sectorPageStory(scenario: SectorScenario) {
  const restore = stubSectorFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    const [lastDock, setLastDock] = createSignal("—");
    return (
      <SectorFrame testId="story-sector-page-frame">
        <SectorSection
          title="Sector page · overview"
          detail={`${SECTOR_SNAPSHOT_LABEL} · scenario: ${scenario}`}
          testId="story-sector-page-section"
        >
          <SymbolDockContext.Provider
            value={{
              preview: () => {},
              endPreview: () => {},
              open: (symbol) => setLastDock(symbol),
              close: () => {},
              pinned: false,
              setOutlet: () => {},
            }}
          >
            <Box
              data-testid="story-sector-page-stage"
              style={{ height: "980px", "min-height": 0, "min-width": 0, overflow: "hidden" }}
            >
              <SectorPage />
            </Box>
          </SymbolDockContext.Provider>
          <Text size="xs" c="dimmed" data-testid="story-sector-page-dock-readout">
            Dock open requested: {lastDock()}
          </Text>
        </SectorSection>
      </SectorFrame>
    );
  });
}

export const Loaded: Story = {
  name: "Loaded · overview dashboard",
  parameters: {
    docs: {
      description: {
        story:
          "Defaults from the page: India market, visual dashboard, sector treemap over six frozen " +
          "sectors (Finance largest), top/weakest cards, alerts and interval movers from the same " +
          "payload. Market select, refresh, Table/Visual toggle and section nav are live against the stub.",
      },
    },
  },
  render: () => sectorPageStory("loaded"),
};

export const Loading: Story = {
  name: "Loading · sector fetch pending",
  parameters: {
    docs: {
      description: {
        story:
          "Header and section nav render while /api/sector never resolves; the overview shows the " +
          "page's own loading read. (The page's 15s timeout would surface the error read in the app.)",
      },
    },
  },
  render: () => sectorPageStory("loading"),
};

export const Error: Story = {
  name: "Error · sector fetch fails, retry wired",
  parameters: {
    docs: {
      description: {
        story:
          "/api/sector answers 500 {detail: upstream unavailable}: the page shows its error banner with " +
          "Retry (which re-runs the stubbed failing request), keeping header and nav visible.",
      },
    },
  },
  render: () => sectorPageStory("error"),
};

export const Empty: Story = {
  name: "Empty · no sectors",
  parameters: {
    docs: {
      description: {
        story:
          "A well-formed response with no sectors and no movers renders the page's explicit empty state.",
      },
    },
  },
  render: () => sectorPageStory("empty"),
};
