// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { configure } from "@testing-library/dom";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { ScreenerPage } from "./ScreenerPage";
import {
  SWING_52W_HIGH_SECTION,
  SWING_52W_LOW_SECTION,
  type Swing52wPayload,
} from "../../api/screener";

vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 10_000 });

const routerHarness = vi.hoisted(() => ({
  routeSignal: { current: null as any },
  navigations: [] as Array<{
    path: string;
    search: Record<string, string | undefined>;
    replace?: boolean;
  }>,
}));
const { routeSignal, navigations } = routerHarness;

vi.mock("@solidjs/router", async () => {
  const { createSignal } = await import("solid-js");
  const state = (routerHarness.routeSignal.current ??= createSignal({
    path: "/screener",
    search: {} as Record<string, string | undefined>,
  }));
  const [route, setRoute] = state;
  const follow = (path: string, search: Record<string, string | undefined>, replace?: boolean) => {
    routerHarness.navigations.push({ path, search, replace });
    setRoute({ path, search });
  };
  const navigate = (url: string, options?: { replace?: boolean }) => {
    const [path, query = ""] = url.split("?");
    follow(path, Object.fromEntries(new URLSearchParams(query).entries()), options?.replace);
  };
  return {
    useSearchParams: () => [
      new Proxy({} as Record<string, string | undefined>, {
        get: (_, key) => route().search[key as string],
        ownKeys: () => Object.keys(route().search),
        getOwnPropertyDescriptor: (_, key) => ({
          enumerable: true,
          configurable: true,
          value: route().search[key as string],
        }),
      }),
      (params: Record<string, string | string[] | null | undefined>, options?: { replace?: boolean }) => {
        const next = { ...route().search };
        for (const [k, v] of Object.entries(params)) {
          if (v == null || v === "" || (Array.isArray(v) && v.length === 0)) delete next[k];
          else next[k] = String(Array.isArray(v) ? v[0] : v);
        }
        follow(route().path, next, options?.replace);
      },
    ],
    useParams: () =>
      new Proxy({} as { tab?: string }, {
        get: (_, key) =>
          key === "tab" ? /^\/screener\/([^/]+)\/?$/.exec(route().path)?.[1] : undefined,
      }),
    useNavigate: () => navigate,
    MemoryRouter: (props: any) => props.children,
    Route: (props: any) => (props.component ? props.component() : props.children),
  };
});

const seedRoute = (url: string) => {
  const [path, query = ""] = url.split("?");
  routeSignal.current[1]({
    path,
    search: Object.fromEntries(new URLSearchParams(query).entries()),
  });
};

const currentRoute = () => routeSignal.current[0]();

const TAB_PANEL_TESTIDS = [
  "screener-panel",
  "fno-tab-panel",
  "watchlist-tab-panel",
  "swing52w-tab-panel",
  "market-tab-panel",
  "correlation-tab-panel",
  "config-tab-panel",
] as const;
const mountedTabPanels = () =>
  TAB_PANEL_TESTIDS.filter((id) => screen.queryByTestId(id) !== null);

const HIGH_PAYLOAD: Swing52wPayload = {
  screener: "52w_high",
  section: SWING_52W_HIGH_SECTION,
  source: "upstox_daily",
  as_of: "2026-12-24T10:15:00+05:30",
  delay_label: "15 min delayed",
  approaching: [
    {
      symbol: "RELIANCE",
      upstox_price: 3020,
      high_52w: 3050,
      section: SWING_52W_HIGH_SECTION,
      swing_gate: { passed: true, rule: "dist_low_pct>=100 + vol_ratio20>=1.5", reasons: [] },
    },
  ],
};
const LOW_PAYLOAD: Swing52wPayload = {
  screener: "52w_low",
  section: SWING_52W_LOW_SECTION,
  source: "upstox_daily",
  approaching: [
    { symbol: "HINDALCO", upstox_price: 610, low_52w: 590, section: SWING_52W_LOW_SECTION },
  ],
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

let fetchMock: ReturnType<typeof vi.fn>;

const defaultProps = {
  screenerOptions: [{ id: "trending", label: "Trending" }],
  activeScreener: "trending",
  onScreenerChange: vi.fn(),
  onConfigScreenerSelect: vi.fn(),
  title: "Trending | Alphashri",
  status: "1 stock",
  isLoading: false,
  autoRefreshSeconds: 60,
  provider: "upstox",
  mode: "intraday",
  onRefresh: vi.fn(),
  onAutoRefreshChange: vi.fn(),
  onProviderChange: vi.fn(),
  onModeChange: vi.fn(),
  approachingStocks: [],
  touchedStocks: [],
  onSymbolClick: vi.fn(),
  onSymbolHover: vi.fn(),
  error: null,
};

const renderPage = (initialRoute: string) => {
  seedRoute(initialRoute);
  return render(() => (
    <UIProvider>
      <ScreenerPage {...defaultProps} />
    </UIProvider>
  ));
};

// Warm the lazy tab chunk during collection, not inside an async assertion.
await import("./swing52w/Swing52wPanel");

beforeEach(() => {
  vi.clearAllMocks();
  navigations.length = 0;
  fetchMock = vi.fn((input: unknown) => {
    const url = String(input);
    if (url.includes("/api/screener?")) {
      const payload = url.includes("screener=52w_low") ? LOW_PAYLOAD : HIGH_PAYLOAD;
      return Promise.resolve(jsonResponse(payload));
    }
    return Promise.resolve(jsonResponse({}));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ScreenerPage · 52W Swing tab composed render", () => {
  it("mounts both 52W swing sections when the tab is selected from another tab", async () => {
    renderPage("/screener/screener");
    expect(await screen.findByTestId("screener-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-swing52w"));
    expect(await screen.findByTestId("swing52w-high-title", undefined, { timeout: 10_000 }))
      .toHaveTextContent(`${SWING_52W_HIGH_SECTION} (1)`);
    expect(screen.getByTestId("swing52w-low-title"))
      .toHaveTextContent(`${SWING_52W_LOW_SECTION} (1)`);
    expect(screen.getByTestId("swing52w-honesty-strip")).toBeInTheDocument();
    expect(mountedTabPanels()).toEqual(["swing52w-tab-panel"]);
    expect(currentRoute().path).toBe("/screener/swing52w");
    expect(screen.getByTestId("tab-swing52w")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("screener-panel")).not.toBeInTheDocument();

    const screenerCalls = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes("/api/screener?"));
    expect(screenerCalls).toHaveLength(2);
    expect(screenerCalls.some((url) => url.includes("screener=52w_high"))).toBe(true);
    expect(screenerCalls.some((url) => url.includes("screener=52w_low"))).toBe(true);
  });

  it("resolves /screener/swing52w and the legacy ?tab=swing52w path to the same sections", async () => {
    renderPage("/?tab=swing52w");
    expect(await screen.findByTestId("swing52w-high-title", undefined, { timeout: 10_000 }))
      .toHaveTextContent(`${SWING_52W_HIGH_SECTION} (1)`);
    expect(screen.getByTestId("swing52w-low-title"))
      .toHaveTextContent(`${SWING_52W_LOW_SECTION} (1)`);

    await waitFor(() => expect(currentRoute().path).toBe("/screener/swing52w"));
    expect(navigations.at(-1)?.replace).toBe(true);
    expect(currentRoute().search.tab).toBeUndefined();
    expect(mountedTabPanels()).toEqual(["swing52w-tab-panel"]);
  });
});
