import { RouterContext } from "@solidjs/router";
import type { JSX } from "solid-js";
import { AuthContext, type User } from "@/components/auth/AuthProvider";
import type { MarketAlert } from "@/components/notifications/MarketAlertCard";
import type { Notification } from "@/state/store/notificationsSlice";
import type { ArticleResponse, NewsItem, NewsSymbol } from "@/components/news/news-types";

/**
 * Frozen lane fixtures. Timestamps for the IST alert log are fixed instants;
 * news stamps are relative offsets so `formatTimeAgo` always reads the same
 * ("2h ago") whenever the story is opened.
 */
export const noop = () => undefined;

const HOUR_MS = 3_600_000;
export const hoursAgo = (hours: number): string =>
  new Date(Date.now() - hours * HOUR_MS).toISOString();

/** Same no-op navigator boundary the options workspace stories use. */
const NO_ROUTER = { navigatorFactory: () => () => undefined };

export function RouterFallback(props: { children: JSX.Element }): JSX.Element {
  return <RouterContext.Provider value={NO_ROUTER as never}>{props.children}</RouterContext.Provider>;
}

export const ADMIN_USER: User = {
  id: 1,
  email: "qa@test.com",
  display_name: "QA Trader",
  initial_capital: 100000,
  created_at: "2026-01-01T00:00:00Z",
  is_admin: true,
};

export const TRADER_USER: User = {
  id: 2,
  email: "trader@example.com",
  display_name: null,
  initial_capital: 250000,
  created_at: "2026-02-01T00:00:00Z",
  is_admin: false,
};

/**
 * A static AuthContext value for consumers only (forms, nav footer). The
 * login/register stubs resolve without touching the network, so a story
 * click can never reach `/api/auth/*`; submit behaviour itself is covered
 * by LoginForm.test.tsx.
 */
export function makeStoryAuth(
  user: User | null,
  overrides: { error?: string | null; loading?: boolean } = {},
) {
  return {
    user,
    isAuthenticated: user !== null,
    loading: overrides.loading ?? false,
    error: overrides.error ?? null,
    retryAfterMs: null,
    login: async () => ({ success: false, error: "Story stub: sign-in is not driven in Storybook." }),
    register: async () => ({
      success: false,
      error: "Story stub: registration is not driven in Storybook.",
    }),
    logout: async () => undefined,
    getAccessToken: () => null,
    fetchWithAuth: async () => new Response(null, { status: 401 }),
    clearError: () => undefined,
  };
}

export function StoryAuth(props: {
  user: User | null;
  error?: string | null;
  loading?: boolean;
  children: JSX.Element;
}): JSX.Element {
  return (
    <AuthContext.Provider
      value={makeStoryAuth(props.user, { error: props.error, loading: props.loading })}
    >
      {props.children}
    </AuthContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// News
// ---------------------------------------------------------------------------

export const NEWS_SYMBOLS: NewsSymbol[] = [
  {
    name: "Reliance Industries",
    code: "RELIANCE",
    url: "https://example.com/reliance",
    trading_symbol: "RELIANCE",
    instrument_key: "NSE_EQ|INE002A01018",
  },
  {
    name: "",
    code: "TCS",
    url: "https://example.com/tcs",
    trading_symbol: "TCS",
  },
];

function newsItem(
  id: string,
  headline: string,
  source: string,
  hours: number,
  extra: Partial<NewsItem> = {},
): NewsItem {
  return {
    id,
    headline,
    description: "",
    source,
    sourceUrl: `https://example.com/news/${id}`,
    publishedAt: hoursAgo(hours),
    fetchedAt: hoursAgo(hours),
    ...extra,
  };
}

export const REUTERS_ITEM_1 = newsItem(
  "story-reliance-results",
  "Reliance Industries beats profit estimates as retail and energy margins expand",
  "Reuters",
  2,
  { sentiment: "BULLISH", impact_score: 8 },
);
export const REUTERS_ITEM_2 = newsItem(
  "story-rbi-rates",
  "RBI holds repo rate steady, flags food inflation as the key watchpoint",
  "Reuters",
  5,
  { sentiment: "NEUTRAL", impact_score: 5 },
);
export const BLOOMBERG_ITEM = newsItem(
  "story-banks-credit",
  "Private-sector banks report steady credit growth; deposit competition intensifies",
  "Bloomberg",
  9,
  { sentiment: "BEARISH", impact_score: 4 },
);
export const MONEYCONTROL_ITEM = newsItem(
  "story-auto-demand",
  "Two-wheeler demand stays firm ahead of the festive season, dealers say",
  "Moneycontrol",
  30,
);

export const NEWS_ITEMS: NewsItem[] = [
  REUTERS_ITEM_1,
  REUTERS_ITEM_2,
  BLOOMBERG_ITEM,
  MONEYCONTROL_ITEM,
];

export const GROUPED_NEWS: Record<string, NewsItem[]> = {
  Reuters: [REUTERS_ITEM_1, REUTERS_ITEM_2],
  Bloomberg: [BLOOMBERG_ITEM],
  Moneycontrol: [MONEYCONTROL_ITEM],
};

export const SOURCE_NAMES = ["Reuters", "Bloomberg", "Moneycontrol"];

export const SOURCE_DATA = [
  { value: "all", label: "All Sources" },
  { value: "reuters", label: "Reuters" },
  { value: "bloomberg", label: "Bloomberg" },
  { value: "moneycontrol", label: "Moneycontrol" },
];

export const ARTICLE_ITEM: NewsItem = {
  ...REUTERS_ITEM_1,
  description: "Reliance Industries reported a quarterly profit ahead of estimates.",
};

export const ARTICLE_CONTENT: ArticleResponse = {
  ...ARTICLE_ITEM,
  summary:
    "Reliance Industries posted a profit ahead of Street estimates, helped by stronger retail volumes and better energy margins. Management kept its capex guidance unchanged.",
  key_points: [
    "Consolidated profit came in ahead of estimates on stronger retail volumes.",
    "Energy margins improved sequentially; capex guidance left unchanged.",
    "Brokerages split on whether the beat is enough to re-rate the stock.",
  ],
  symbols: NEWS_SYMBOLS,
  trade_ideas: [
    {
      symbol: "RELIANCE",
      direction: "LONG",
      reasoning: "Beat plus margin expansion; buy on sustained trade above the results-day high.",
    },
    {
      symbol: "TCS",
      direction: "SHORT",
      reasoning: "Defensive IT names lagged the index after the RBI decision.",
    },
  ],
  description:
    "Reliance Industries reported a quarterly profit ahead of estimates, helped by stronger retail volumes and improving energy margins.\n\nAnalysts said the retail business continued to gain share, while the energy segment benefited from stronger refining margins. The company kept its capital expenditure guidance unchanged.",
  analysis_status: "done",
};

export const ARTICLE_FAILED_CONTENT: ArticleResponse = {
  ...ARTICLE_ITEM,
  description:
    "Reliance Industries reported a quarterly profit ahead of estimates.\n\nThe summary pass failed, so the raw article text is shown without analysis.",
  analysis_status: "failed",
  summary: "This summary must stay hidden while analysis_status is failed.",
};

// ---------------------------------------------------------------------------
// Notifications / market alerts
// ---------------------------------------------------------------------------

const ALERT_TS = Date.parse("2026-11-19T11:13:00+05:30");

export const OI_BURST_ALERT: MarketAlert = {
  id: "story-oi-1",
  kind: "oi_burst",
  severity: "alert",
  symbol: "NIFTY",
  title: "Call OI burst — 25,400 CE",
  detail: "+1.84M OI added in 3 min",
  metrics: [
    { label: "dOI", value: "+1.84M", tone: "up" },
    { label: "Spot", value: "25,304", tone: "neutral" },
  ],
  ts: ALERT_TS,
  source: "Nifty OI tape",
};

export const PRICE_SPIKE_ALERT: MarketAlert = {
  id: "story-px-1",
  kind: "price_spike",
  severity: "critical",
  symbol: "RELIANCE",
  title: "Price spike +4.2% in 5 min",
  detail: "2500 to 2605 on expanding volume",
  metrics: [
    { label: "Move", value: "+4.20%", tone: "up" },
    { label: "RelVol", value: "6.1x", tone: "up" },
  ],
  ts: ALERT_TS + 120_000,
  source: "Price tape",
  href: "#story-alert-reliance-chart",
};

export const VOLUME_ALERT: MarketAlert = {
  id: "story-vol-1",
  kind: "volume_spike",
  severity: "watch",
  symbol: "TCS",
  title: "Volume spike 3.4x average",
  detail: "Highest 5-min volume this week",
  metrics: [{ label: "RelVol", value: "3.4x", tone: "neutral" }],
  ts: ALERT_TS + 240_000,
  source: "Volume tape",
};

export const BREAKOUT_ALERT: MarketAlert = {
  id: "story-brk-1",
  kind: "breakout",
  severity: "info",
  symbol: "INFY",
  title: "Breakout above prior-day high",
  detail: "Held for two consecutive 5-min closes",
  ts: ALERT_TS + 360_000,
  source: "Breakout scanner",
};

export const SYSTEM_ALERT: MarketAlert = {
  id: "story-sys-1",
  kind: "system",
  severity: "info",
  symbol: "MARKET",
  title: "Feed resumed after a brief gap",
  detail: "No ticks were lost during the reconnect",
  ts: ALERT_TS + 480_000,
  source: "Feed health",
};

export const STORY_ALERTS: MarketAlert[] = [
  OI_BURST_ALERT,
  PRICE_SPIKE_ALERT,
  VOLUME_ALERT,
  BREAKOUT_ALERT,
  SYSTEM_ALERT,
];

/** Seeded into the real notifications slice store by the container story. */
export const STORY_NOTIFICATIONS: Notification[] = [
  {
    id: "story-notif-success",
    type: "success",
    message: "Paper order accepted — RELIANCE 10 shares at market.",
    timestamp: ALERT_TS,
  },
  {
    id: "story-notif-error",
    type: "error",
    message: "Order rejected — insufficient margin for the short leg.",
    timestamp: ALERT_TS + 60_000,
  },
  {
    id: "story-notif-warning",
    type: "warning",
    message: "Option chain refreshed with delayed quotes.",
    timestamp: ALERT_TS + 120_000,
  },
  {
    id: "story-notif-info",
    type: "info",
    message: "Session pulse is live; catalyst feed updated.",
    timestamp: ALERT_TS + 180_000,
  },
];
