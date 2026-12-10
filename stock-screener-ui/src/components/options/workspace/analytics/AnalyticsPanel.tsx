import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch, untrack, type JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import {
  OPTIONS_ACCENT,
  OPTIONS_BORDER,
  OPTIONS_MUTED,
  OPTIONS_TEXT,
} from "@/ui/palette";
import type { ChainRow } from "@/api/optionsDock";
import type { DockLeg } from "@/state/optionsDock";
import { optionsDockState } from "@/state/optionsDock";
import { loadAnalytics, optionsAnalyticsState, refreshAnalytics } from "@/state/optionsAnalytics";
import { dteYearsBetween } from "@/utils/optionsMath";
import { ProbPanel } from "@/components/options-dock/analytics/ProbPanel";
import { SmilePanel } from "@/components/options-dock/analytics/SmilePanel";
import { SurfacePanel } from "@/components/options-dock/analytics/SurfacePanel";
import { TermPanel } from "@/components/options-dock/analytics/TermPanel";
import { WorkspacePanel } from "../common/WorkspacePanel";
import { WorkspaceState } from "../common/WorkspaceState";

export type WorkspaceAnalyticsTab = "skew" | "iv" | "positioning";

const TABS: ReadonlyArray<{ id: WorkspaceAnalyticsTab; label: string; testId: string }> = [
  { id: "skew", label: "Skew", testId: "analytics-workspace-tab-skew" },
  { id: "iv", label: "IV", testId: "analytics-workspace-tab-iv" },
  { id: "positioning", label: "Positioning", testId: "analytics-workspace-tab-positioning" },
];

export interface AnalyticsPanelProps {
  /** Controlled tab; omit for local state. */
  tab?: WorkspaceAnalyticsTab;
  onTabChange?: (tab: WorkspaceAnalyticsTab) => void;
  symbol?: string;
  rows?: readonly ChainRow[];
  spot?: number;
  atmIv?: number | null;
  legs?: readonly DockLeg[];
  expiry?: string | null;
  dteYears?: number;
  "data-testid"?: string;
  className?: string;
}

/**
 * One tab set over the existing analytics panels. No KPI wall and no second
 * strip: each tab reuses one surface already owned by the options dock.
 */
export function AnalyticsPanel(props: AnalyticsPanelProps) {
  const [internal, setInternal] = createSignal<WorkspaceAnalyticsTab>(props.tab ?? "skew");
  const active = () => props.tab ?? internal();
  const select = (tab: WorkspaceAnalyticsTab) => {
    if (props.tab === undefined) setInternal(tab);
    props.onTabChange?.(tab);
  };

  const symbol = createMemo(() => (props.symbol ?? optionsDockState.symbol ?? "").trim().toUpperCase());
  const rows = createMemo<ChainRow[]>(() => [...(props.rows ?? optionsDockState.chain?.rows ?? [])]);
  const legs = createMemo<DockLeg[]>(() => [...(props.legs ?? optionsDockState.legs ?? [])]);
  const spot = () => props.spot ?? optionsDockState.chain?.spot ?? 0;
  const atmIv = () => props.atmIv ?? optionsDockState.chain?.atmIv ?? null;
  const expiry = () => props.expiry ?? optionsDockState.expiry ?? null;
  const dteYears = () =>
    props.dteYears ??
    (expiry() ? dteYearsBetween(new Date().toISOString().slice(0, 10), expiry()!) : 7 / 365);
  // The what-if horizon is passed in years; the disclosure has to name it in days.
  const dteDays = () => {
    const days = Math.round(dteYears() * 365);
    return Number.isFinite(days) && days > 0 ? days : 1;
  };

  // Only REAL priced legs may ride the backend analytics request: a leg whose
  // entry premium is missing/≤0 has no price to project, so the whole basket
  // falls back to the leg-free payload and the local ProbPanel read. The
  // what-if spot/IV/DTE overrides are deliberately NOT sent — they stay a
  // local projection (explicit non-goal); only the traded basket is real.
  // Basket-definition guard (mirrors the dock panel): the backend prices POP
  // per expiry over that expiry's dated subset, while the chart prices every
  // leg — sending a basket whose dated legs belong to another expiry would
  // paint a subset POP over the all-legs curve. Send legs only when every
  // dated leg is the selected expiry (undated legs ride every backend
  // subset, matching the all-legs chart); otherwise load leg-free under the
  // plain symbol key so ProbPanel keeps its labelled local fallback. Reading
  // expiry() here makes the tracked effect below re-evaluate on expiry or
  // basket changes (fetchKey derives from this guarded basket).
  const fetchLegs = createMemo<DockLeg[] | undefined>(() => {
    const current = legs();
    const selectedExpiry = expiry();
    const sendable = current.every((leg) => !leg.expiry || leg.expiry === selectedExpiry);
    return current.length > 0 &&
      sendable &&
      current.every((leg) => Number.isFinite(leg.premium) && leg.premium > 0)
      ? current
      : undefined;
  });
  const fetchKey = createMemo(() => {
    const basket = fetchLegs();
    const legsPart = basket
      ? basket
          .map(
            (leg) =>
              `${leg.expiry}|${leg.type}|${leg.strike}|${leg.side}|${leg.premium}|${leg.lots}|${leg.lotSize}`,
          )
          .join(";")
      : "";
    return `${symbol()}|${legsPart}`;
  });

  let lastFetchKey: string | null = null;
  let fetchTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const key = fetchKey();
    const current = symbol();
    const basket = fetchLegs();
    if (!current || key === lastFetchKey) return;
    lastFetchKey = key;
    if (fetchTimer) clearTimeout(fetchTimer);
    // Debounce ~300ms: leg edits arrive per keystroke/slider tick, and each
    // one would otherwise fire its own analytics request; a burst coalesces
    // into the single basket the user settles on.
    fetchTimer = setTimeout(() => {
      fetchTimer = undefined;
      untrack(() => void loadAnalytics(current, basket));
    }, 300);
  });
  onCleanup(() => {
    if (fetchTimer) clearTimeout(fetchTimer);
    fetchTimer = undefined;
    lastFetchKey = null;
  });

  const data = () => optionsAnalyticsState.data;
  const ready = () => optionsAnalyticsState.status === "ready" && data() != null;
  const isError = () => optionsAnalyticsState.status === "error";
  // Dock semantics (options-dock AnalyticsPanel): a retained frame left in
  // the store by a failed refresh is never handed to the chain/local panels
  // as if live — they get only a ready frame and fall back to chain/local
  // reads under the stale caption. IV panels cannot derive Term/Surface
  // from the chain, so their retained frame is the only paintable read on
  // error; it is shown only with that caption (never behind a spinner).
  const liveData = () => (ready() ? data() : null);
  const ivData = () => (ready() ? data() : isError() ? data() : null);
  const bf25 = () => liveData()?.expiries.find((entry) => entry.date === expiry())?.bf25 ?? null;
  const rr25 = () => liveData()?.expiries.find((entry) => entry.date === expiry())?.rr25 ?? null;
  // Per-expiry probability: the selected expiry's backend block wins over the
  // payload's top-level (front-expiry) probability; no block → front as today.
  const probData = createMemo(() => {
    const payload = liveData();
    if (!payload) return null;
    const selected = expiry();
    const entry = selected ? payload.expiries.find((candidate) => candidate.date === selected) : undefined;
    return entry?.probability ? { ...payload, probability: entry.probability } : payload;
  });
  const onKeyDown = (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = TABS.findIndex((tab) => tab.id === active());
    let next = index;
    if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "Home") next = 0;
    else next = TABS.length - 1;
    const tab = TABS[next].id;
    select(tab);
    (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.focus();
  };

  return (
    <WorkspacePanel
      title="Analytics"
      kicker={symbol() || "No underlying"}
      data-testid={props["data-testid"] ?? "workspace-analytics"}
      className={`min-h-0 min-w-0 ${props.className ?? ""}`}
      actions={
        <Button
          size="xs"
          variant="subtle"
          disabled={!symbol() || optionsAnalyticsState.status === "loading"}
          onClick={() => void refreshAnalytics()}
          data-testid="analytics-workspace-refresh"
        >
          Refresh
        </Button>
      }
    >
      <Show
        when={symbol()}
        fallback={<WorkspaceState kind="empty" message="Select an underlying." data-testid="analytics-workspace-empty" />}
      >
        <Box
          data-testid="analytics-workspace-content-wrap"
          className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-1"
        >
          <Box
            role="tablist"
            aria-label="Options analytics"
            data-testid="analytics-workspace-tablist"
            onKeyDown={onKeyDown}
            className="flex min-h-[30px] min-w-0 shrink-0 gap-1 overflow-x-auto border-b"
            style={{ "border-color": OPTIONS_BORDER }}
          >
            <ForTabs active={active()} select={select} />
          </Box>

          <Show when={optionsAnalyticsState.status === "error"}>
            <WorkspaceState
              kind="error"
              message={optionsAnalyticsState.error?.message ?? "Analytics unavailable."}
              actionLabel="Retry"
              onAction={() => void refreshAnalytics()}
              data-testid="analytics-workspace-error"
            />
          </Show>

          <Box
            role="tabpanel"
            id={`analytics-panel-${active()}`}
            aria-labelledby={`analytics-tab-${active()}`}
            tabIndex={0}
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto lg:overflow-hidden"
            data-testid="analytics-workspace-content"
          >
            <Switch>
              <Match when={active() === "skew"}>
                {/* Single-panel stack: inherited dock internals already
                    shrink correctly — caption/wings/footer are shrink-0
                    (~75px fixed) and the chart slot is flex-1 above its own
                    160px floor, so at a 420px tabpanel the chart keeps
                    ~345px and the footer is never pushed out. No host floor
                    is duplicated here. The host column owns the fill so the
                    error-only stale caption is a shrink-0 row inside it:
                    SmilePanel's flex-1 root shrinks by that row instead of
                    the caption pushing the footer past the tabpanel. */}
                <Box className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <Show when={isError()}>
                    <AnalyticsStaleCaption text="Stale — refresh failed · Showing chain data — analytics unavailable" />
                  </Show>
                  <SmilePanel
                    rows={rows()}
                    spot={spot()}
                    atmIv={atmIv()}
                    legs={legs()}
                    bf25={bf25()}
                    rr25={rr25()}
                    data={liveData()}
                  />
                </Box>
              </Match>
              <Match when={active() === "iv"}>
                <Switch>
                  <Match when={ivData()}>
                    <Box className="flex h-full min-h-0 min-w-0 w-full flex-col gap-1 overflow-x-hidden overflow-y-auto">
                    <Show when={isError()}>
                      <AnalyticsStaleCaption text="Stale — refresh failed · Showing retained analytics" />
                    </Show>
                    {/* Height budget (tabpanel): fixed rows are ~146px total
                        (2×16px host labels, ~20px header/caption, ~35px
                        footers, 4px gap), so at 420px two 240px panels need
                        484px — shrinking both charts into 420px would leave
                        ~137px charts inside ~194px panels. The stack is
                        therefore the explicit scroll owner below 484px and
                        each wrapper keeps a 240px floor (panel ~224px, chart
                        ~169px, above the smile chart's 160px floor); at
                        >=484px flex-1 wrappers stretch to fill with no
                        scrollbar, so tall layouts are unchanged. Wrappers
                        still clip internally, keeping each shrink-0 footer
                        pinned inside its panel — scrollable here is never
                        clipped by the tabpanel's lg:overflow-hidden. On
                        error the stale caption is a shrink-0 first row of
                        this same stack, so it adds scroll height only and
                        the 240px wrapper floors are untouched. */}
                    <Box className="flex min-h-[240px] min-w-0 w-full flex-1 flex-col overflow-hidden">
                      <Text component="span" size="xs" c={OPTIONS_MUTED} className="uppercase">By expiry</Text>
                      <TermPanel data={ivData()!} selectedExpiry={expiry()} />
                    </Box>
                    <Box className="flex min-h-[240px] min-w-0 w-full flex-1 flex-col overflow-hidden border-t" style={{ "border-color": OPTIONS_BORDER }}>
                      <Text component="span" size="xs" c={OPTIONS_MUTED} className="uppercase">By strike × expiry</Text>
                      <SurfacePanel data={ivData()!} selectedExpiry={expiry()} />
                    </Box>
                    </Box>
                  </Match>
                  <Match when={isError()}>
                    {/* No action here: the banner above the tabpanel owns
                        Retry, so this panel row never duplicates its
                        workspace-state-action button. */}
                    <WorkspaceState
                      kind="error"
                      message={optionsAnalyticsState.error?.message ?? "Analytics unavailable."}
                      data-testid="analytics-workspace-iv-error"
                    />
                  </Match>
                  <Match when={!ready()}>
                    <WorkspaceState kind="loading" message="Loading analytics" data-testid="analytics-workspace-loading" />
                  </Match>
                </Switch>
              </Match>
              <Match when={active() === "positioning"}>
                {/* h-full is load-bearing: the tabpanel is a block box, so
                    flex-1 alone is inert and the wrapper collapsed to its
                    content height, voiding the rest of tall panels. The host
                    owns the fill because develop ProbPanel's root is only
                    `flex-1 min-h-0` (no h-full, no className prop): this
                    definite-height column stretches it, its flex-1 chart
                    grows/shrinks inside, and the shrink-0 scenario/footer
                    rows stay pinned at the wrapper bottom. No host px floor
                    (was 260px): at a 420px tabpanel the fixed rows (24px DTE
                    label + ~41px scenario + ~35px footer) leave a ~320px
                    chart and ProbPanel's own 96px canvas floor is the only
                    internal minimum — a host floor would force overflow past
                    a shorter tabpanel and clip the footer under its
                    lg:overflow-hidden. On error the stale caption is a
                    shrink-0 first row inside this same column, so ProbPanel
                    shrinks by that row and its footer stays pinned. */}
                <Box
                  className="flex h-full min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden"
                  role="group"
                  aria-label="Probability of profit analysis"
                >
                  <Show when={isError()}>
                    <AnalyticsStaleCaption text="Stale — refresh failed · Showing chain data — analytics unavailable" />
                  </Show>
                  <Text
                    component="span"
                    size="xs"
                    c={OPTIONS_MUTED}
                    className="shrink-0 pb-2"
                    data-testid="analytics-workspace-dte-label"
                  >
                    Prob · what-if DTE {dteDays()}d
                  </Text>
                  <ProbPanel
                    legs={legs()}
                    spot={spot()}
                    iv={atmIv()}
                    dteYears={dteYears()}
                    data={probData()}
                  />
                </Box>
              </Match>
            </Switch>
          </Box>
        </Box>
      </Show>
    </WorkspacePanel>
  );
}

function AnalyticsStaleCaption(props: { text: string }): JSX.Element {
  return (
    <Box
      className="flex h-[18px] shrink-0 items-center border-b px-2"
      style={{ "border-color": OPTIONS_BORDER }}
      data-testid="analytics-workspace-stale-caption"
    >
      <Text component="span" size="xs" c={OPTIONS_MUTED} className="truncate font-mono uppercase">
        {props.text}
      </Text>
    </Box>
  );
}

function ForTabs(props: {
  active: WorkspaceAnalyticsTab;
  select: (tab: WorkspaceAnalyticsTab) => void;
}): JSX.Element {
  return (
    <For each={TABS}>
      {(tab) => (
        <button
          type="button"
          role="tab"
          id={`analytics-tab-${tab.id}`}
          aria-controls={`analytics-panel-${tab.id}`}
          data-tab={tab.id}
          data-testid={tab.testId}
          aria-selected={props.active === tab.id}
          tabIndex={props.active === tab.id ? 0 : -1}
          onClick={() => props.select(tab.id)}
          className="inline-flex shrink-0 items-center border-b-2 px-1.5 py-1 font-mono text-ui-micro uppercase outline-none focus-visible:ring-1"
          style={{
            "border-color": props.active === tab.id ? OPTIONS_ACCENT : "transparent",
            color: props.active === tab.id ? OPTIONS_TEXT : OPTIONS_MUTED,
          }}
        >
          {tab.label}
        </button>
      )}
    </For>
  );
}

export default AnalyticsPanel;
