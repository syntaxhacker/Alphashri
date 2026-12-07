import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "ShellHomeNews/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the shell-home-news story lane. Every staged story renders from frozen " +
          "fixtures in ./fixtures.tsx with real @/ui primitives; nothing polls, fetches, or needs " +
          "app providers beyond the context boundaries noted per story. Surfaces that own their " +
          "effects are excluded below with the exact coupling, and their separable children are " +
          "storied instead.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "AppLayout (src/components/layout/AppLayout.tsx)",
    "excluded: page-shell container. It reads useLocation (router), fires useSurgeAlertTotal (fetchSurges on mount), runs useOrderFlowFeedHealth (60s fetchWithAuth poll of /api/orderflow/status for the whole shell), hosts NotificationsPanel, and switches desktop/mobile drawers on a media query. Its test harness vi.mocks NavbarNested, MarketTicker, NewsPanel and fetchSurges, which Storybook cannot reuse. Separable rail pieces are storied in Navigation (NavbarLinksGroup, NavbarNested, UserButton).",
  ],
  [
    "MarketTicker and MarketStatus (src/components/layout/MarketTicker.tsx)",
    "excluded: no ticker props exist to inject. MarketTicker polls the market-ticker endpoint immediately and every 5 minutes, gated by the wall-clock IST session (isMarketOpenNow plus the holidays store) and the localStorage enabled flag; TickerItem is not exported and needs the symbol-dock context. MarketStatus shares the same clock/holiday gate, so its live/closed read would flip with the viewer's time. Covered by MarketTicker.test.tsx with pinned clocks.",
  ],
  [
    "SidebarHeader (src/components/layout/SidebarHeader.tsx)",
    "excluded: although surgeTotal and the callbacks are props, the header embeds NewsPanel2 (fetchNewsSources on mount plus the news WebSocket), MarketStatus (clock gate above) and, when expanded, MarketTicker (polling fetch). Even the collapsed rail keeps the clock-driven MarketStatus dot. Its bell badge text is computed by the pure surgeAlertCount helpers, unit-tested in surgeAlertCount.test.ts.",
  ],
  [
    "NavbarLinksGroup, NavbarNested, UserButton",
    "storied in Navigation. NavbarLinksGroup needs useNavigate, satisfied by a no-op RouterContext navigator (the options-workspace story pattern); NavbarNested additionally reads AuthContext (admin fixture shows Admin, trader fixture hides it) and the global useColorScheme signal. No fetch or polling mounts in any of them.",
  ],
  [
    "HomePage (src/pages/home/HomePage.tsx)",
    "excluded: page container. It hydrates the saved-config window store (transport fetch/localStorage), reads the sections-config store, measures the WindowManager canvas, and hosts SessionPulseBar plus HomeMonitorView, which poll the catalyst store. The transport prop seam only covers persistence; the catalyst children still fetch.",
  ],
  [
    "HomeMonitorView (src/components/home/HomeMonitorView.tsx)",
    "excluded: every region reads useCatalystToday, the singleton store that fetches the daily catalyst payload on first acquire and re-polls every 30s; there is no data prop or seed export (only a reset). The radar region also mounts whatever getPanelSpec('catalyst.radar') returns from the app registry. Its tests vi.mock the catalyst store and the registry. The one exportable pure piece, buildSessionChecks, is a data projection with no renderable surface and is pinned by HomeMonitorView.test.tsx.",
  ],
  [
    "SessionPulseBar (src/components/home/SessionPulseBar.tsx)",
    "excluded: zero-prop consumer of the same useCatalystToday poll (fetch on acquire, 30s cadence, visibility pause). Rendering it in Storybook would issue the catalyst request instead of showing frozen values; its tests vi.mock @/state/catalystStore.",
  ],
  [
    "News surfaces (NewsList, NewsHelpers, ArticleDetail, SentimentBadge, ImpactScore, TradeIdeaCard)",
    "storied in NewsList, ArticleDetail and NewsPrimitives. All are prop-driven; the only clock in them is formatTimeAgo, neutralised with relative-offset fixtures so the stamps read identically in every session.",
  ],
  [
    "NotificationsPanel (src/components/notifications/NotificationsPanel.tsx)",
    "excluded in its opened state: opening fires fetchSurges(page 0) and there are no event props to inject, so a populated modal cannot be reached without mocking the api module. Its internal SurgeCard is not exported. The closed state renders no visible surface. formatSurgeMove and mergeSurgeEvents are pure and unit-tested. NotificationItem, NotificationContainer (seeded real slice store) and the MarketAlert family are storied in Notifications.",
  ],
  [
    "NotificationContainer (src/components/notifications/NotificationContainer.tsx)",
    "storied: it reads the notifications slice through useAppSelector with no provider, and the slice store is seedable via setNotificationsStore, so the seeded story uses the app's own store with no module mock. Empty store renders nothing (the Show guard), noted in the story rather than staged as a blank specimen.",
  ],
  [
    "AuthProvider (src/components/auth/AuthProvider.tsx)",
    "provider-only, excluded: on mount checkAuth reads localStorage tokens, then fetches /api/auth/me (with a refresh-token retry) whenever a token exists, and login/register/logout all call the network. Whether it fetches at all would depend on the reviewer's localStorage, so it is not deterministic story material. Its consumers are storied against a static AuthContext value in AuthForms and Navigation; provider behaviour is pinned by AuthProvider.test.tsx with a mocked fetch.",
  ],
  [
    "LoginForm and RegisterForm (src/components/auth/LoginForm.tsx)",
    "storied in AuthForms against a static AuthContext.Provider value whose login/register stubs resolve locally — the same context boundary the components consume in the app, with no module mock and no network reachable from a story click. Submit flows, validation precedence and parser-error sanitisation are covered by LoginForm.test.tsx.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel
          title="Shell / Home / News coverage · exclusions"
          detail="Why the unstaged surfaces are absent"
          testId="story-shell-home-news-coverage-frame"
        >
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-shell-home-news-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
