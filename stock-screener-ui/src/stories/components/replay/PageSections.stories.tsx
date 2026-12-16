import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { MemoryRouter, Route, createMemoryHistory, useLocation } from "@solidjs/router";
import { Stack, Text } from "@/ui";
import { ReplayConfigBar } from "@/components/replay/ReplayConfig";
import { ReplayPage } from "@/components/replay/ReplayPage";
import ReplayShell from "@/components/replay/core/ReplayShell";
import StrategySwitcher from "@/components/replay/strategies/StrategySwitcher";
import week52ChaserPlugin from "@/components/replay/strategies/week52Chaser";
import smcIfvgPlugin from "@/components/replay/strategies/smcIfvg";
import type { ReplayBundle, ReplayTrade as TickTrade } from "@/components/replay/tick";
import type { ReplayConfig as ReplayConfigType } from "@/types/replay";
import { reset as resetReplayState } from "@/state/replay";
import { solidStory } from "@/stories/solidStory";
import { Frame, TICK_BARS, TICK_TRADES } from "./fixtures";

const DETAIL = "frozen replay fixtures · scoped fetch stub, no SSE stream";

const meta: Meta = {
  title: "App/Replay/PageSections",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Page-level replay sections: the config bar, the page itself, the strategy shell host and the strategy switcher. " +
          "ReplayStats, ReplayChart, ReplayTradeLog, ReplayPositions, ReplaySummaryPanel and ReplayMainView are storied " +
          "in TablesAndStats and Charts. Replay itself runs over SSE " +
          "(api/replay.runReplay -> readSseStream), but the stream starts only from the Run click, so no fake stream is needed or installed anywhere here: " +
          "the page story resets the replay store to its fresh default (the OptionsReplay container precedent) and never clicks Run. " +
          "ReplayConfigBar/ReplayPage mount fetches (bots, holidays, saved configs) are intercepted by a scoped window.fetch stub returning frozen payloads " +
          "and delegating every other URL to the real fetch (the options-paper story precedent), restored after mount settles. " +
          "ReplayShell is staged with the manual week52-chaser plugin, which provably does not fetch before Run (ReplayShell.test.tsx). " +
          "StrategySwitcher is staged inside a MemoryRouter, the same harness its unit test uses. " +
          "Not staged, with reasons: NtChart, OverlayCanvas and TickReplayChart stay composed through TradeReplayCard (Tick); useTickReplayFeed, useReplayState, " +
          "useReplayClock, stableReveal, format and the overlay/mockBars helpers are hooks/pure functions with unit tests and no renderable surface; " +
          "the vwap-orb plugin and the factory catalog timeline plugins (orb, sr-breakout, ema-cross, 52w-target, blind-52w, short-52w-failed, adx-trend, volume-surge) " +
          "auto-fetch on shell mount and have no panel of their own, so their loaded surfaces would need a fabricated fetch stream; the catalog review plugins " +
          "(smc, smc-chop) reuse the shared tradeStatChips panel already storied via week52Chaser (Strategies) and smcIfvg (below).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

/** Frozen mount payloads, copied from ReplayConfig.test.tsx (bots, Republic Day holiday). */
const FETCH_BOTS = [
  { uuid: "bot-1", name: "Bot Alpha" },
  { uuid: "bot-2", name: "Bot Beta" },
];
const FETCH_HOLIDAYS = [{ date: "2026-01-26", description: "Republic Day", type: "trading" }];

function jsonResponse(payload: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
}

/**
 * Scope a window.fetch stub to the three GETs ReplayConfigBar fires on mount
 * (bot list, holidays, saved configs), so the bar and the page render their
 * frozen options instead of calling the API. Every other URL delegates to
 * the real fetch; the stub is restored once mount fetches have settled
 * (options-paper story precedent). Save/Delete/Load actions and the symbol
 * search are not exercised, so their real endpoints are never reached here.
 */
function renderWithReplayConfigFetch(story: () => HTMLElement): HTMLElement {
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/bots")) return jsonResponse(FETCH_BOTS);
    if (url.includes("/api/holidays")) return jsonResponse({ holidays: FETCH_HOLIDAYS });
    if (url.includes("/api/replay/configs")) return jsonResponse({ configs: [] });
    return original.call(window, input, init);
  }) as typeof fetch;
  const host = story();
  window.setTimeout(() => {
    window.fetch = original;
  }, 250);
  return host;
}

function ConfigSpecimen(props: { config: ReplayConfigType; isRunning?: boolean }) {
  const [config, setConfig] = createSignal<ReplayConfigType>({ ...props.config });
  return (
    <ReplayConfigBar
      config={config()}
      isRunning={props.isRunning ?? false}
      setConfig={(patch) => setConfig((c) => ({ ...c, ...patch }))}
      startReplay={() => undefined}
      stopReplay={() => undefined}
      reset={() => undefined}
    />
  );
}

const IDLE_CONFIG: ReplayConfigType = {
  date: "2025-01-15",
  end_date: "",
  strategy: "ALL",
  symbols: ["NETWEB"],
  refresh_cache: false,
  bot_uuid: "",
};

function configBarStory(
  name: string,
  title: string,
  metaLine: string,
  testId: string,
  story: string,
  config: ReplayConfigType,
  isRunning = false,
) {
  return {
    name,
    parameters: { docs: { description: { story } } },
    render: () =>
      renderWithReplayConfigFetch(() =>
        solidStory(() => (
          <Frame width={1180} title={title} detail={DETAIL} testId={testId}>
            <Stack gap="xs">
              <Text size="xs" c="dimmed">{metaLine} · stub serves Bot Alpha/Beta, Republic Day holiday, no saved configs</Text>
              <ConfigSpecimen config={config} isRunning={isRunning} />
            </Stack>
          </Frame>
        )),
      ),
  } satisfies StoryObj;
}

export const ConfigBarIdle: Story = configBarStory(
  "ReplayConfigBar · idle",
  "Config bar · idle",
  "date + symbol selected: Run and Reset enabled, symbol chip shown",
  "story-replay-config-idle-frame",
  "Baseline ready state: Run and Reset enabled, NETWEB chip shown, bot select populated from the stub. " +
    "Run/Stop/Reset/Save/Load are local no-ops here: in the app Run saves the config and starts the SSE replay, and Save/Delete call the configs API. " +
    "Config edits update the local signal only.",
  IDLE_CONFIG,
);

export const ConfigBarNoDate: Story = configBarStory(
  "ReplayConfigBar · no date",
  "Config bar · no date",
  "Run disabled, no Reset",
  "story-replay-config-nodate-frame",
  "Empty date and no symbols: Run disabled and no Reset offered — the bar refuses an unscoped replay.",
  { ...IDLE_CONFIG, date: "", symbols: [] },
);

export const ConfigBarRunning: Story = configBarStory(
  "ReplayConfigBar · running",
  "Config bar · running",
  "Stop replaces Run/Save/Load; no Reset",
  "story-replay-config-running-frame",
  "While a replay runs, Stop replaces Run/Save/Load and Reset disappears; the controls lock around the live run.",
  IDLE_CONFIG,
  true,
);

export const ConfigBarHoliday: Story = configBarStory(
  "ReplayConfigBar · holiday date",
  "Config bar · holiday date",
  "warning beside the controls",
  "story-replay-config-holiday-frame",
  "2026-01-26 is in the stubbed holiday list (Republic Day): the bar warns beside the controls instead of silently running a non-session.",
  { ...IDLE_CONFIG, date: "2026-01-26", symbols: [] },
);

export const ReplayPageEmpty: Story = {
  name: "ReplayPage · empty initial state",
  parameters: {
    docs: {
      description: {
        story:
          "The real ReplayPage at its designed landing state: the replay store is reset to its fresh default first (same shape as ReplayPage.test.tsx's mock state, " +
          "and the resetOptionsPaper pattern from the options-replay container story), so the toolbar, empty stats and empty chart+log paint with no trades. " +
          "Nothing is fetched or streamed: the SSE run starts only from the config bar's Run button, which is not clicked. Two honest side effects remain — " +
          "the config bar's mount GETs are served by this story's scoped fetch stub, and useReplayState mirrors the config into the URL with history.replaceState, " +
          "which in the Storybook iframe drops the ?id= query from the address bar (display unaffected; a browser refresh will not restore this story).",
      },
    },
  },
  render: () =>
    renderWithReplayConfigFetch(() =>
      solidStory(() => {
        resetReplayState();
        return (
          <Frame width={1440} height={720} title="Replay page · empty initial state" detail={DETAIL} testId="story-replay-page-frame">
            <ReplayPage />
          </Frame>
        );
      }),
    ),
};

export const ShellManualIdle: Story = {
  name: "ReplayShell · manual plugin, pre-Run",
  parameters: {
    docs: {
      description: {
        story:
          "ReplayShell hosting the manual-mode week52-chaser plugin before Run: strategy label/subtitle, session date chips, the run hint, disabled playback strip, " +
          "empty chart host and the 0-closed trades card. Manual plugins fetch only on an explicit Run (asserted in ReplayShell.test.tsx), so this state needs no stub; " +
          "clicking Run would GET /api/poc/replay/week52-chaser and typing in the symbol field would search the symbols API — neither is exercised.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} title="Replay shell · manual plugin, pre-Run" detail={DETAIL} testId="story-replay-shell-frame">
        <ReplayShell plugin={week52ChaserPlugin} />
      </Frame>
    )),
};

export const StrategySwitcherRouter: Story = {
  name: "StrategySwitcher · MemoryRouter / no Router",
  parameters: {
    docs: {
      description: {
        story:
          "StrategySwitcher inside the MemoryRouter harness its unit test uses (current strategy vwap-orb selected; changing the select navigates the in-memory " +
          "history to /poc/replay/{id} only — no real URL or fetch). Below, the same switcher outside any Router renders nothing, which is its guarded no-op path.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const history = createMemoryHistory();
      history.set({ value: "/poc/replay/vwap-orb", scroll: false, replace: true });
      function SwitcherPage() {
        const location = useLocation();
        return (
          <Stack gap="xs">
            <StrategySwitcher currentId="vwap-orb" />
            <Text size="xs" c="dimmed">In-memory location: {location.pathname}</Text>
          </Stack>
        );
      }
      return (
        <Frame width={880} title="Strategy switcher · MemoryRouter / no Router" detail={DETAIL} testId="story-replay-switcher-frame">
          <Stack gap="md">
            <Stack gap="xs">
              <Text size="xs" c="dimmed">Inside a Router — every registered plugin is an option:</Text>
              <MemoryRouter history={history}>
                <Route path="/poc/replay/:strategyId" component={SwitcherPage} />
              </MemoryRouter>
            </Stack>
            <Stack gap="xs">
              <Text size="xs" c="dimmed">Outside a Router the switcher renders nothing:</Text>
              <StrategySwitcher currentId="vwap-orb" />
            </Stack>
          </Stack>
        </Frame>
      );
    }),
};

const SMC_TRADES: TickTrade[] = TICK_TRADES.map((t, i) => ({
  ...t,
  stack: (i === 0 ? "inv" : "retest") as "inv" | "retest",
  kind: (i === 0 ? "inv" : "retest") as "inv" | "retest",
}));
const SMC_BUNDLE: ReplayBundle = { bars: TICK_BARS, trades: SMC_TRADES };

export const SmcIfvgPluginPanel: Story = {
  name: "smcIfvg plugin · panel + explainer",
  parameters: {
    docs: {
      description: {
        story:
          "smcIfvgPlugin.panel/summary/card.explainer over the frozen tick bundle with stack tags assigned (trade 1 inv, trade 2 retest), mirroring the week52Chaser " +
          "specimen in Strategies. The plugin's loaded shell surface is not staged: in review mode the shell auto-fetches both entry feeds on mount via the plugin's own load().",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="SMC iFVG · plugin panel + explainer" detail={DETAIL} testId="story-replay-smc-frame">
        <Stack gap="sm">
          {smcIfvgPlugin.panel?.(SMC_BUNDLE, undefined)}
          <Text size="sm">{String(smcIfvgPlugin.summary?.(SMC_BUNDLE, undefined))}</Text>
          <Text size="xs" c="dimmed">inv: {smcIfvgPlugin.card?.explainer?.(SMC_TRADES[0], undefined)}</Text>
          <Text size="xs" c="dimmed">retest: {smcIfvgPlugin.card?.explainer?.(SMC_TRADES[1], undefined)}</Text>
        </Stack>
      </Frame>
    )),
};
