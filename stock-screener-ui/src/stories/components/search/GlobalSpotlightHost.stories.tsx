import type { Meta, StoryObj } from "@storybook/html-vite";
import { RouterContext } from "@solidjs/router";
import { createSignal, onCleanup } from "solid-js";
import { Box, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { GlobalSpotlightHost } from "@/components/search/GlobalSpotlightHost";
import {
  SymbolDockContext,
  type SymbolDockApi,
} from "@/components/common/symbolDockContext";
import { saveSpotlightCache, spotlightCacheKey } from "@/components/search/spotlightCache";
import { pushRecent, recentsStorageKey } from "@/components/search/spotlightRecents";
import { writeCachedMarketSnapshot } from "@/api/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "../charts/market.fixtures";
import { SPOTLIGHT_FIXTURE_THEMES } from "./fixtures";
import { GLOBAL_SPOTLIGHT_FIXTURE_INDEX, GLOBAL_SPOTLIGHT_FIXTURE_RECENTS } from "./globalFixtures";

const SNAPSHOT_CACHE_KEY = "alphashri.market_snapshot.v1.all_equity";
const PENDING_PATCH_KEY = "spotlight.pendingPatch.v1";
const MARKET_OPENER_KEY = "__alphashriMarketSpotlightOpener";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function clearHostStorage(): void {
  try {
    sessionStorage.removeItem(SNAPSHOT_CACHE_KEY);
    sessionStorage.removeItem(PENDING_PATCH_KEY);
    localStorage.removeItem(spotlightCacheKey("india"));
    localStorage.removeItem(recentsStorageKey("india"));
  } catch {
    // Storage unavailable in this frame — the seeds below are best-effort too.
  }
  delete (window as unknown as Record<string, unknown>)[MARKET_OPENER_KEY];
}

/**
 * Seed the host's designed persistence seams before mount, the way
 * primeDockCaches seeds the dock caches: the spotlight index cache
 * (saveSpotlightCache over the frozen global fixture index), MRU recents
 * (pushRecent over the fixture recents), and the snapshot hub's session cache
 * (writeCachedMarketSnapshot over the frozen market rows — the WatchlistPanel
 * precedent, so hub rows() paint from cache while the live snapshot/stream
 * requests are held pending by the fetch stub).
 */
function seedHostIndia(): void {
  clearHostStorage();
  saveSpotlightCache(GLOBAL_SPOTLIGHT_FIXTURE_INDEX);
  for (const item of [...GLOBAL_SPOTLIGHT_FIXTURE_RECENTS].reverse()) pushRecent(item, "india");
  writeCachedMarketSnapshot("all_equity", {
    asOf: "2026-11-20T15:30:00+05:30",
    universe: "all_equity",
    total: MARKET_ROWS.length,
    updateMode: "frozen",
    rows: MARKET_ROWS,
  });
}

/**
 * Scope the fetch stub to the host's two network boundaries: the snapshot
 * hub's snapshot/stream pair stays pending (the cached frame paints, exactly
 * as in WatchlistPanel.stories) and the themes list answers the frozen
 * fixture themes. Everything else delegates. Restored on cleanup.
 */
function stubHostFetch(): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/market/snapshot")) return new Promise<Response>(() => {});
    if (url.includes("/api/sector/themes")) {
      return Promise.resolve(
        jsonResponse({
          themes: SPOTLIGHT_FIXTURE_THEMES.map((theme) => ({
            name: theme.name,
            member_count: theme.memberCount ?? 0,
          })),
        }),
      );
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
    clearHostStorage();
  };
}

const meta: Meta = {
  title: "App/Search/GlobalSpotlightHost",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The headless ⌘K host (src/components/search/GlobalSpotlightHost.tsx): owns the open flag, the " +
          "per-universe index (hub rows + themes + page/action items over the spotlight cache), recents, and " +
          "every apply translation into dock opens / navigations / pending market patches. The palette itself " +
          "is storied in App/Search/GlobalSpotlight; this story mounts the real host behind its designed " +
          "boundaries — a recording RouterContext navigator and SymbolDockContext (the RouterFallback / " +
          "inert-dock-default precedents), seeded spotlight/snapshot caches, and a scoped fetch stub holding " +
          "the snapshot/stream pending — so picking a page, stock or market item exercises the host's own " +
          "wiring and echoes into the desk readout. No Market panel is mounted, so no window market opener is " +
          "registered and market items take the pending-patch + navigate path. The host's open state is " +
          "internal and hotkey-only, so the harness stages it by dispatching the real ⌘K chord (the " +
          "WalkForwardPanel story's programmatic-event precedent); pressing ⌘K again toggles closed.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function hostStory(seeded: boolean, note: string) {
  if (seeded) seedHostIndia();
  else clearHostStorage();
  const restore = stubHostFetch();
  return solidStory(() => {
    onCleanup(restore);
    const [last, setLast] = createSignal("—");
    const chord = setTimeout(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    }, 80);
    onCleanup(() => clearTimeout(chord));

    // Recording hosts at the designed context boundaries (StubAuth precedent):
    // navigate targets and dock opens land in the readout instead of leaving the canvas.
    const navValue = {
      navigatorFactory: () => (to: unknown) => setLast(`navigate → ${String(to)}`),
    };
    const dockApi: SymbolDockApi = {
      preview: () => undefined,
      endPreview: () => undefined,
      open: (symbol, mode, market) =>
        setLast(`dock open → ${symbol} (${mode ?? "chart"}${market ? `, ${market}` : ""})`),
      close: () => undefined,
      pinned: false,
      setOutlet: () => undefined,
    };

    return (
      <RouterContext.Provider value={navValue as never}>
        <SymbolDockContext.Provider value={dockApi}>
          <DemoStack width={1180}>
            <DemoPanel
              title="Global spotlight host"
              detail={`${SNAPSHOT_LABEL} · seeded spotlight cache + recents + snapshot cache`}
              meta={note}
              testId="story-global-spotlight-host-frame"
            >
              <Box
                data-testid="story-global-spotlight-host-stage"
                style={{
                  position: "relative",
                  height: "600px",
                  overflow: "hidden",
                  background: palette.SURFACE,
                  border: `1px solid ${palette.BORDER}`,
                  "border-radius": "6px",
                  padding: "16px",
                  "box-sizing": "border-box",
                }}
              >
                <Box
                  style={{
                    display: "flex",
                    "flex-direction": "column",
                    gap: "16px",
                    height: "100%",
                    "box-sizing": "border-box",
                  }}
                >
                  <Box style={{ display: "flex", "align-items": "center", gap: "16px" }}>
                    <Text size="sm" fw={600}>Alphashri Desk</Text>
                    <Text size="xs" c="dimmed">⌘K toggles the global search palette</Text>
                  </Box>
                  <Box style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                    <Box style={{ display: "flex", gap: "16px" }}>
                      <Text size="xs" fw={600}>Symbol</Text>
                      <Text size="xs" fw={600}>Sector</Text>
                      <Text size="xs" fw={600}>Close</Text>
                      <Text size="xs" fw={600}>Change %</Text>
                    </Box>
                    {[0, 1, 2, 3].map(() => (
                      <Box
                        style={{
                          height: "28px",
                          background: palette.SURFACE_ALT,
                          border: `1px solid ${palette.BORDER}`,
                          "border-radius": "4px",
                        }}
                      />
                    ))}
                  </Box>
                  <Text size="xs" c="dimmed" data-testid="story-global-spotlight-host-last" aria-live="polite">
                    {`Host action: ${last()}`}
                  </Text>
                </Box>
                <GlobalSpotlightHost />
              </Box>
            </DemoPanel>
          </DemoStack>
        </SymbolDockContext.Provider>
      </RouterContext.Provider>
    );
  });
}

export const HostOpenIndia: Story = {
  name: "GlobalSpotlightHost · open over seeded India index",
  parameters: {
    docs: {
      description: {
        story:
          "Seeded india universe: the palette opens (staged ⌘K) over the merged cache index — recents first " +
          "(RELIANCE, NIFTY), then pages/actions and market items; after the host's 250ms debounce it rebuilds " +
          "from the cached hub rows + stubbed themes. A page pick records navigate, a stock pick records the " +
          "dock open, a sector/index pick records the /screener/market navigation (pending patch), and a " +
          "universe action switches the host universe. Esc or ⌘K again closes.",
      },
    },
  },
  render: () => hostStory(true, "seeded india index + recents · ⌘K staged open"),
};

export const HostIndexing: Story = {
  name: "GlobalSpotlightHost · indexing (no cache, no rows)",
  parameters: {
    docs: {
      description: {
        story:
          "Cold start with every seed cleared and the snapshot requests held pending: no cached index and no " +
          "hub rows, so the host's index stays null and the opened palette renders its indexing/waiting state " +
          "instead of an empty result list.",
      },
    },
  },
  render: () => hostStory(false, "no seeds · index null · indexing state"),
};
