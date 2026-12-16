import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { AgriPage } from "@/pages/agri/AgriPage";
import type { AgriFiltersResponse, AgriPricesResponse, AgriSourcesResponse } from "@/types/agri";
import { Box, Stack, Text, UIProvider } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoStack } from "../app/StoryFrame";

/**
 * Fixtures copied from src/pages/agri/AgriPage.test.tsx (filtersPayload,
 * sourcesPayload, pricesPayload). The test mocks @/api/agri with vi.mock and
 * EChart at the module boundary; Storybook cannot reuse vi.mock, so these
 * stories intercept only the three public /api/agri/* paths at the network
 * boundary (the ThemeBoard/BacktestHistory precedent), restore fetch on
 * cleanup, and let the real EChart draw. AgriContainer adds nothing: it is a
 * six-line passthrough rendering <AgriPage />, so mounting AgriPage covers it.
 */
const filtersPayload: AgriFiltersResponse = {
  ok: true,
  as_of: "2026-11-17",
  freshness_days: 2,
  commodities: [
    { key: "rice", label: "Rice", group: "cereals", unit: "INR/quintal" },
    { key: "wheat", label: "Wheat", group: "cereals", unit: "INR/quintal" },
    { key: "maize", label: "Maize", group: "cereals", unit: "INR/quintal" },
    { key: "onion", label: "Onion", group: "vegetables", unit: "INR/quintal" },
    { key: "potato", label: "Potato", group: "vegetables", unit: "INR/quintal" },
    { key: "tomato", label: "Tomato", group: "vegetables", unit: "INR/quintal" },
    { key: "chilli", label: "Chilli", group: "spices", unit: "INR/quintal" },
  ],
  groups: [
    { key: "cereals", label: "Cereals" },
    { key: "vegetables", label: "Vegetables" },
    { key: "spices", label: "Spices" },
  ],
  states: ["Maharashtra", "Karnataka", "Delhi"],
  districts: ["Nashik", "Pune", "Kolar", "New Delhi"],
  markets: ["Lasalgaon", "Nashik", "Pune", "Kolar", "New Delhi"],
  state_districts: {
    Maharashtra: ["Nashik", "Pune"],
    Karnataka: ["Kolar"],
    Delhi: ["New Delhi"],
  },
  district_markets: {
    "Maharashtra||Nashik": ["Lasalgaon", "Nashik"],
    "Maharashtra||Pune": ["Pune"],
    "Karnataka||Kolar": ["Kolar"],
    "Delhi||New Delhi": ["New Delhi"],
  },
};

const sourcesPayload: AgriSourcesResponse = {
  default: "local",
  sources: [
    {
      id: "local",
      label: "Local cache",
      dataset: "local",
      as_of: "2026-11-21",
      rows: 2328450,
      status: "available",
    },
    {
      id: "release:data-2026-11",
      label: "Release data-2026-11",
      dataset: "data-2026-11",
      as_of: "2026-11-21",
      rows: 42,
      status: "available",
    },
  ],
};

const pricesPayload: AgriPricesResponse = {
  ok: true,
  as_of: "2026-11-17",
  freshness_days: 2,
  data_source: "db",
  filters: { commodity: "onion", range: "6m" },
  kpis: {
    modal: 2150,
    min: 1980,
    max: 2310,
    unit: "INR/quintal",
    chg_1w_pct: 1.2,
    chg_1m_pct: -3.4,
    chg_6m_pct: 8.9,
    market_count: 42,
    arrivals_qtl: 18340,
    arrivals_unit: "qtl",
    msp: 2185,
    distance_to_msp_pct: -1.6,
  },
  series: [
    { date: "2026-11-10", modal: 2124, min: 1900, max: 2300, arrivals_qtl: 900, market_count: 40 },
    { date: "2026-11-17", modal: 2150, min: 1980, max: 2310, arrivals_qtl: 1200, market_count: 42 },
  ],
  snapshot: [
    {
      key: "onion",
      label: "Onion",
      group: "vegetables",
      date: "2026-11-17",
      modal: 2150,
      min: 1980,
      max: 2310,
      markets: 42,
      chg_1w_pct: 1.2,
      chg_1m_pct: -3.4,
      chg_6m_pct: 8.9,
    },
    {
      key: "wheat",
      label: "Wheat",
      group: "cereals",
      date: "2026-11-17",
      modal: 2450,
      min: 2200,
      max: 2600,
      markets: 30,
      chg_1w_pct: 0.8,
      chg_1m_pct: 2.1,
      chg_6m_pct: -3,
    },
    {
      key: "tomato",
      label: "Tomato",
      group: "vegetables",
      date: "2026-11-17",
      modal: 1800,
      min: 1600,
      max: 2000,
      markets: 9,
      chg_1w_pct: -2,
      chg_1m_pct: -5.6,
      chg_6m_pct: -7,
    },
  ],
  quotes: [
    {
      date: "2026-11-17",
      state: "Maharashtra",
      district: "Nashik",
      market: "Lasalgaon",
      variety: "Onion",
      grade: "A",
      min: 1980,
      modal: 2150,
      max: 2310,
      arrivals_qtl: 1200,
    },
    {
      date: "2026-11-17",
      state: "Karnataka",
      district: "Kolar",
      market: "Kolar",
      variety: "Onion",
      grade: "A",
      min: 2000,
      modal: 2200,
      max: 2400,
      arrivals_qtl: 300,
    },
  ],
  quotes_total: 118,
  comparison: [
    {
      key: "wheat",
      label: "Wheat",
      points: [
        { date: "2026-10-17", modal: 2380 },
        { date: "2026-11-10", modal: 2400 },
        { date: "2026-11-17", modal: 2450 },
      ],
    },
  ],
  warnings: [],
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type AgriScenario = "loaded" | "prices-error";

/**
 * AgriPage fetches via @/api/agri with raw global fetch; intercept only the
 * three /api/agri/* paths and delegate everything else, restoring fetch on
 * cleanup. Prices serves the one frozen payload for any selection, exactly
 * like the test's mockResolvedValue.
 */
function stubAgriFetch(scenario: AgriScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/agri/prices")) {
      if (scenario === "prices-error") {
        return Promise.resolve(jsonResponse({ detail: "upstream unavailable" }, 500));
      }
      return Promise.resolve(jsonResponse(pricesPayload));
    }
    if (url.includes("/api/agri/filters")) return Promise.resolve(jsonResponse(filtersPayload));
    if (url.includes("/api/agri/sources")) return Promise.resolve(jsonResponse(sourcesPayload));
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Agri/AgriPage",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Page-level /agri route surface (src/pages/agri/AgriPage.tsx; AgriContainer.tsx is its " +
          "prop-less passthrough and adds no surface of its own). The page reads useSearchParams, " +
          "fetches /api/agri/sources|filters|prices on mount/selection, and draws hero/rank/season/" +
          "dispersion with the real EChart. AgriPage.test.tsx mocks @/api/agri (filtersPayload/" +
          "sourcesPayload/pricesPayload) and wraps MemoryRouter; these stories reuse those frozen " +
          "payloads verbatim and answer the same three paths through a scoped window.fetch stub " +
          "(ThemeBoard/BacktestHistory precedent) inside a real MemoryRouter (OptionsReplay-page " +
          "precedent), so toolbar selects, ranges, mode strips, view toggles and Retry stay wired. " +
          "Prices serves the frozen payload for any selection, as the test mock does.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function agriPageStory(scenario: AgriScenario, url: string, label: string, note: string) {
  const restore = stubAgriFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    const history = createMemoryHistory();
    history.set({ value: url, replace: true });
    return (
      <UIProvider>
        <DemoStack width={1440}>
          <Stack gap="sm">
            <Stack gap="xs">
              <Text size="xs" fw={700} tt="uppercase" c="primary">{label}</Text>
              <Text size="xs" c="dimmed" style={{ "line-height": 1.5 }}>{note}</Text>
            </Stack>
            <Box
              data-testid="story-agri-page-frame"
              style={{
                height: "940px",
                "min-height": 0,
                "min-width": 0,
                border: "1px solid var(--color-fin-border)",
                "border-radius": "4px",
                "background-color": "var(--color-fin-surface)",
                overflow: "hidden",
              }}
            >
              <MemoryRouter history={history}>
                <Route path="/agri" component={AgriPage} />
              </MemoryRouter>
            </Box>
          </Stack>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const LoadedOverview: Story = {
  name: "Loaded · overview (onion, 6m)",
  parameters: {
    docs: {
      story:
        "Defaults from /agri: onion + 6m range, local source (no source in the URL), headline KPIs " +
        "(₹2,150 modal, +1.2% / −3.4% / +8.9%, 42 mandis, MSP ₹2,185), hero/rank/season/dispersion " +
        "charts and the spark universe. Source, group/commodity cascade selects, range strip, mode " +
        "strip and Overview/Categories/Data toggles are live against the stub.",
    },
  },
  render: () =>
    agriPageStory(
      "loaded",
      "/agri",
      "Agri page · loaded — onion, 6m",
      "Real AgriPage at 1440×940 · scoped /api/agri/* stub over frozen test payloads · real EChart",
    ),
};

export const DeepLinkHydration: Story = {
  name: "Deep link · wheat cascade, distribution mode",
  parameters: {
    docs: {
      story:
        "Shareable URL from AgriPage.test.tsx: commodity=wheat, group=cereals, Karnataka→Kolar→Kolar, " +
        "range=1m, mode=distribution. Selections hydrate from the URL (distribution draws the boxplot " +
        "EDA option); the frozen payload is still served for the prices request, as in the test mock.",
    },
  },
  render: () =>
    agriPageStory(
      "loaded",
      "/agri?commodity=wheat&group=cereals&state=Karnataka&district=Kolar&market=Kolar&range=1m&mode=distribution",
      "Agri page · deep link — wheat cascade, distribution mode",
      "URL-hydrated selections · frozen payload served for any prices request (test-mock behaviour)",
    ),
};

export const PricesError: Story = {
  name: "Error · prices fetch fails, retry wired",
  parameters: {
    docs: {
      story:
        "Filters/sources load so the toolbar renders, but /api/agri/prices answers 500 " +
        "{detail: upstream unavailable}: the page shows the Could not load agri data banner with " +
        "Retry (which re-runs the stubbed failing request), keeping the toolbar visible.",
    },
  },
  render: () =>
    agriPageStory(
      "prices-error",
      "/agri",
      "Agri page · error — prices fetch fails",
      "Toolbar renders; /api/agri/prices answers 500 · banner + Retry stays wired to the stub",
    ),
};
