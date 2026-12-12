import { createMemo, For, Index, Match, Show, Switch, type Accessor, type JSX } from "solid-js";
import { Badge, Box, Button, Loader, Text, useMediaQuery } from "@/ui";
import type { CatalystBreadth, CatalystRow, CatalystSector, CatalystToday } from "@/api/catalysts";
import { useCatalystToday } from "@/state/catalystStore";
import type { DockPanelApi, DockPanelContext, DockPanelSpec } from "../dock/types";
import { getPanelSpec } from "../window/panelRegistry";
import { formatIstStamp, isSafeSourceUrl } from "../catalyst/catalystRows";
import { formatPercentage } from "@/utils/ui-helpers";
import { clearHomeDerivedCache, readHomeDerived, type HomeCacheScope } from "./homeDerivedCache";
import type { HomeMarketDescriptor } from "@/config/homeMarket";

/**
 * The Monitor owns no data: every region is either a registered dock panel or a
 * presentation of the one shared catalyst payload. Mounting the panel specs
 * means a region cannot drift from the Desk rendering of the same source.
 */

const PANEL_API: DockPanelApi = {
  data: () => undefined,
  commands: {},
  settings: () => ({}),
  onSettingsChange: () => {},
};

const CATALYST_RADAR_ID = "catalyst.radar";

type CheckStatus = "pass" | "fail" | "pending";

interface SessionCheck {
  id: string;
  label: string;
  status: CheckStatus;
  value: string;
}

function finite(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A sub-0.005% move rounds to "-0.00%" — show a plain zero instead. */
function pct(value: number | null | undefined): string {
  if (value != null && Number.isFinite(value) && Math.abs(value) < 0.005) {
    return formatPercentage(0, 2, false);
  }
  return formatPercentage(value, 2, true);
}

function countText(value: number | null | undefined, locale: string): string {
  const n = finite(value);
  return n === null ? "—" : n.toLocaleString(locale, { maximumFractionDigits: 0 });
}

function volumeText(value: number | null | undefined): string {
  const n = finite(value);
  return n === null ? "—" : `${n.toFixed(1)}×`;
}

function changeTone(value: number | null): "success" | "error" | "dimmed" {
  if (value === null || value === 0) return "dimmed";
  return value > 0 ? "success" : "error";
}

function breadthValue(breadth: CatalystBreadth | null, locale: string): string {
  if (!breadth) return "—";
  const advancing = countText(breadth.advancing, locale);
  const declining = countText(breadth.declining, locale);
  if (advancing === "—" && declining === "—") return "—";
  const total = countText(breadth.total, locale);
  return total === "—" ? `${advancing} / ${declining}` : `${advancing} / ${declining} of ${total}`;
}

function maxRelVolume(data: CatalystToday): number | null {
  let max: number | null = null;
  for (const row of data.rows ?? []) {
    const value = finite(row.rel_volume);
    if (value === null) continue;
    if (max === null || value > max) max = value;
  }
  return max;
}

function scheduledCount(data: CatalystToday): number {
  return (data.rows ?? []).filter((row) => row.kind === "event" && row.state === "scheduled")
    .length;
}

function positioningCount(data: CatalystToday): number {
  return (data.rows ?? []).filter((row) => row.kind === "positioning").length;
}

/**
 * Fingerprints name only the fields each projection actually reads. A clock or
 * warning-only tick therefore scores a hit, while any reading that can change
 * the rows changes the fingerprint. `rows` is deliberately not passed whole:
 * most of its fields cannot affect these three projections.
 */
function checksFingerprint(data: CatalystToday): unknown {
  return {
    sector: data.sector,
    rows: (data.rows ?? []).map((row) => ({
      kind: row.kind,
      state: row.state,
      rel_volume: row.rel_volume,
    })),
  };
}

function leadersFingerprint(rows: CatalystRow[]): unknown {
  return rows.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    move_pct: row.move_pct,
    rel_volume: row.rel_volume,
  }));
}

function newsFingerprint(rows: CatalystRow[]): unknown {
  return rows.map((row) => ({
    symbol: row.symbol,
    headline: row.headline,
    source: row.source,
    source_url: row.source_url,
    first_seen: row.first_seen,
  }));
}

/**
 * Each line either has a measurement or is explicitly pending. A missing field
 * never becomes a green tick: that would turn "source unavailable" into "all
 * clear", which is the exact failure the empty-state rules exist to prevent.
 */
export function buildSessionChecks(data: CatalystToday, locale: string): SessionCheck[] {
  const sector: CatalystSector | null = data.sector;
  const change = finite(sector?.change_pct);
  const relative = finite(sector?.relative_strength_pct);
  const advancing = finite(sector?.breadth?.advancing);
  const declining = finite(sector?.breadth?.declining);
  const volume = maxRelVolume(data);
  const scheduled = scheduledCount(data);
  const positioning = positioningCount(data);

  return [
    {
      id: "scheduled",
      label: "Scheduled catalyst",
      status: scheduled > 0 ? "pass" : "fail",
      value: `${scheduled} scheduled`,
    },
    {
      id: "demand",
      label: "Demand tailwind",
      status: change === null ? "pending" : change > 0 ? "pass" : "fail",
      value: change === null ? "—" : pct(change),
    },
    {
      id: "positioning",
      label: "Positioning",
      status: positioning > 0 ? "pass" : "fail",
      value: `${positioning} flagged`,
    },
    {
      id: "relative-strength",
      label: "Relative strength",
      status: relative === null ? "pending" : relative > 0 ? "pass" : "fail",
      value: relative === null ? "—" : pct(relative),
    },
    {
      id: "breadth",
      label: "Breadth",
      status:
        advancing === null || declining === null
          ? "pending"
          : advancing > declining
            ? "pass"
            : "fail",
      value: breadthValue(sector?.breadth ?? null, locale),
    },
    {
      id: "volume",
      label: "Volume",
      status: volume === null ? "pending" : volume >= 1.5 ? "pass" : "fail",
      value: volumeText(volume),
    },
  ];
}

const STATUS_BADGE: Record<CheckStatus, { label: string; color: string }> = {
  pass: { label: "PASS", color: "success" },
  fail: { label: "FAIL", color: "error" },
  pending: { label: "N/A", color: "dimmed" },
};

function MonitorPanel(props: {
  title: string;
  testId: string;
  heading?: boolean;
  className?: string;
  children: JSX.Element;
}) {
  return (
    <section
      data-testid={props.testId}
      role="region"
      aria-label={props.title}
      class={`flex min-h-0 min-w-0 flex-col overflow-hidden border border-fin-border bg-fin-surface ${props.className ?? ""}`}
    >
      <Show when={props.heading}>
        <header class="flex h-7 shrink-0 items-center border-b border-fin-border bg-fin-surface-alt px-2">
          <Text size="xs" fw={700} className="min-w-0 truncate uppercase tracking-wide">
            {props.title}
          </Text>
        </header>
      </Show>
      <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{props.children}</div>
    </section>
  );
}

function RegionNote(props: { testId: string; children: JSX.Element }) {
  return (
    <Box
      data-testid={props.testId}
      class="flex h-full min-h-0 items-center justify-center px-3 py-2 text-center"
    >
      <Text size="xs" c="dimmed">
        {props.children}
      </Text>
    </Box>
  );
}

function RegionError(props: { testId: string; message: string; onRetry: () => void }) {
  return (
    <Box
      data-testid={props.testId}
      role="alert"
      class="flex h-full min-h-0 flex-col items-center justify-center gap-2 px-3 py-2 text-center"
    >
      <Text size="xs" c="error">
        {props.message}
      </Text>
      <Button size="xs" variant="subtle" onClick={props.onRetry} data-testid={`${props.testId}-retry`}>
        Retry
      </Button>
    </Box>
  );
}

function RegionLoading(props: { testId: string; label: string }) {
  return (
    <Box
      data-testid={props.testId}
      class="flex h-full min-h-0 items-center justify-center gap-2 px-3 py-2"
    >
      <Loader size="xs" />
      <Text size="xs" c="dimmed">
        {props.label}
      </Text>
    </Box>
  );
}

/**
 * A dock panel rendered in place. `getPanelSpec` is the only registry lookup:
 * an unregistered id is an explicit gap, not a silently blank cell.
 */
function PanelRegion(props: {
  id: string;
  title: string;
  testId: string;
  className?: string;
  heading?: boolean;
  context: Accessor<DockPanelContext>;
}) {
  const spec = createMemo<DockPanelSpec | undefined>(() => getPanelSpec(props.id));
  return (
    <MonitorPanel
      title={props.title}
      testId={props.testId}
      heading={props.heading}
      className={props.className}
    >
      <Show
        when={spec()}
        fallback={
          <RegionNote testId={`${props.testId}-missing`}>
            {props.title} panel is not registered.
          </RegionNote>
        }
      >
        {spec()!.mount(props.context, PANEL_API)}
      </Show>
    </MonitorPanel>
  );
}

function SectorPulse(props: { onRetry: () => void; market: HomeMarketDescriptor }) {
  const store = useCatalystToday();
  const data = () => store.data();
  const sector = () => data()?.sector ?? null;

  const advancing = () => finite(sector()?.breadth?.advancing);
  const total = () => finite(sector()?.breadth?.total);
  const advancingWidth = () => {
    const adv = advancing();
    const all = total();
    if (adv === null || all === null || all <= 0) return null;
    return Math.max(0, Math.min(100, (adv / all) * 100));
  };

  // min-h reserves the settled height (header + 4 rows + breadth bar) so the
  // loading state cannot push SectorLeaders down when data lands (CLS).
  return (
    <MonitorPanel title="SECTOR PULSE" testId="monitor-auto-pulse" heading className="min-h-[134px] shrink-0">
      <Switch>
        <Match when={store.error() && !data()}>
          <RegionError
            testId="monitor-auto-error"
            message={store.error() ?? "SECTOR UNAVAILABLE"}
            onRetry={props.onRetry}
          />
        </Match>
        <Match when={store.loading() && !data()}>
          <RegionLoading testId="monitor-auto-loading" label="LOADING…" />
        </Match>
        <Match when={!data() || !sector()}>
          <RegionNote testId="monitor-auto-empty">NO SECTOR DATA</RegionNote>
        </Match>
        <Match when={true}>
          <Box className="flex min-h-0 flex-col gap-1.5 px-2 py-1.5">
            <Box className="flex items-baseline justify-between gap-2">
              <Text size="xs" fw={700} data-testid="monitor-auto-label">
                {sector()?.label ?? "SECTOR"}
              </Text>
              <Text
                size="xs"
                fw={700}
                className="font-mono tabular-nums"
                c={
                  finite(sector()?.change_pct) === null
                    ? "dimmed"
                    : (sector()!.change_pct as number) > 0
                      ? "success"
                      : (sector()!.change_pct as number) < 0
                        ? "error"
                        : "dimmed"
                }
                data-testid="monitor-auto-change"
              >
                {pct(sector()?.change_pct)}
              </Text>
            </Box>

            <Box className="flex items-baseline justify-between gap-2">
              <Text size="xs" c="dimmed">
                RELATIVE STRENGTH
              </Text>
              <Text
                size="xs"
                fw={600}
                className="font-mono tabular-nums"
                data-testid="monitor-auto-rs"
              >
                {pct(sector()?.relative_strength_pct)}
              </Text>
            </Box>

            <Box className="flex items-baseline justify-between gap-2">
              <Text size="xs" c="dimmed">
                BREADTH
              </Text>
              <Text
                size="xs"
                fw={600}
                className="font-mono tabular-nums"
                data-testid="monitor-auto-breadth"
              >
                {breadthValue(sector()?.breadth ?? null, props.market.priceLocale)}
              </Text>
            </Box>

            <Show when={advancingWidth() !== null}>
              <Box className="h-1 w-full overflow-hidden bg-fin-negative" aria-hidden="true">
                <Box class="h-full bg-fin-positive" style={{ width: `${advancingWidth()}%` }} />
              </Box>
            </Show>

            <Box className="flex items-baseline justify-between gap-2">
              <Text size="xs" c="dimmed">
                {props.market.vixLabel}
              </Text>
              <Text
                size="xs"
                fw={600}
                className="font-mono tabular-nums"
                data-testid="monitor-auto-vix"
              >
                {finite(data()?.market?.vix) === null
                  ? "—"
                  : (data()!.market!.vix as number).toFixed(2)}
              </Text>
            </Box>
          </Box>
        </Match>
      </Switch>
    </MonitorPanel>
  );
}

function SessionPlan(props: {
  onRetry: () => void;
  scope: () => HomeCacheScope;
  market: HomeMarketDescriptor;
}) {
  const store = useCatalystToday();
  const data = () => store.data();
  // Index keeps the row DOM alive; the cache keeps the array alive too, so a
  // clock-only tick does not rebuild all six objects just to hand back equals.
  const checks = createMemo(() => {
    const payload = data();
    if (!payload) return [];
    return readHomeDerived<SessionCheck[]>(
      "session-checks",
      props.scope(),
      checksFingerprint(payload),
      () => buildSessionChecks(payload, props.market.priceLocale),
    );
  });

  // min-h reserves the settled height (header + 6 check rows) so the loading
  // state cannot push CatalystNews down when data lands (CLS).
  return (
    <MonitorPanel title="SESSION PLAN" testId="home-session-plan" heading className="min-h-[179px] shrink-0">
      <Switch>
        <Match when={store.error() && !data()}>
          <RegionError
            testId="session-plan-error"
            message={store.error() ?? "PLAN UNAVAILABLE"}
            onRetry={props.onRetry}
          />
        </Match>
        <Match when={store.loading() && !data()}>
          <RegionLoading testId="session-plan-loading" label="LOADING…" />
        </Match>
        <Match when={!data()}>
          <RegionNote testId="session-plan-empty">NO SNAPSHOT</RegionNote>
        </Match>
        <Match when={true}>
          <Box className="flex min-h-0 flex-col divide-y divide-fin-border">
            <Index each={checks()}>
              {(check) => (
                <Box
                  data-testid={`session-check-${check().id}`}
                  data-status={check().status}
                  class="flex items-center gap-2 px-2 py-1"
                >
                  <Text size="xs" className="min-w-0 flex-1 truncate">
                    {check().label}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                    className="shrink-0 font-mono tabular-nums"
                    data-testid={`session-check-${check().id}-value`}
                  >
                    {check().value}
                  </Text>
                  <Badge
                    size="xs"
                    variant="dot"
                    color={STATUS_BADGE[check().status].color}
                    data-testid={`session-check-${check().id}-status`}
                  >
                    {STATUS_BADGE[check().status].label}
                  </Badge>
                </Box>
              )}
            </Index>
          </Box>
        </Match>
      </Switch>
    </MonitorPanel>
  );
}

function CatalystRegion(props: { className?: string; context: Accessor<DockPanelContext> }) {
  return (
    <PanelRegion
      id={CATALYST_RADAR_ID}
      title="CATALYST RADAR"
      testId="monitor-region-catalyst"
      className={props.className}
      context={props.context}
    />
  );
}

function SectorLeaders(props: {
  className?: string;
  onRetry: () => void;
  scope: () => HomeCacheScope;
}) {
  const store = useCatalystToday();
  const rows = createMemo<CatalystRow[]>(() => {
    const all = store.data()?.rows ?? [];
    return readHomeDerived<CatalystRow[]>(
      "sector-leaders",
      props.scope(),
      leadersFingerprint(all),
      () =>
        [...all]
          .filter((row) => finite(row.move_pct) !== null)
          .sort((a, b) => Math.abs(b.move_pct ?? 0) - Math.abs(a.move_pct ?? 0))
          .slice(0, 5),
    );
  });

  return (
    <MonitorPanel
      title="SECTOR LEADERS"
      testId="monitor-auto-leaders"
      heading
      className={props.className}
    >
      <Switch>
        <Match when={store.error() && !store.data()}>
          <RegionError
            testId="monitor-leaders-error"
            message={store.error() ?? "LEADERS UNAVAILABLE"}
            onRetry={props.onRetry}
          />
        </Match>
        <Match when={store.loading() && !store.data()}>
          <RegionLoading testId="monitor-leaders-loading" label="LOADING…" />
        </Match>
        <Match when={rows().length === 0}>
          <RegionNote testId="monitor-leaders-empty">NO LEADERS</RegionNote>
        </Match>
        <Match when={true}>
          <Box className="flex min-h-0 flex-col divide-y divide-fin-border">
            <For each={rows()}>
              {(row) => (
                <Box
                  data-testid={`monitor-leader-${row.symbol}`}
                  class="flex items-baseline gap-2 px-2 py-1"
                >
                  <Text size="xs" fw={700} className="min-w-0 flex-1 truncate">
                    {row.symbol}
                  </Text>
                  <Text size="xs" c="dimmed" className="min-w-0 max-w-[110px] truncate">
                    {row.name ?? "—"}
                  </Text>
                  <Text
                    size="xs"
                    fw={700}
                    c={changeTone(finite(row.move_pct))}
                    className="shrink-0 font-mono tabular-nums"
                  >
                    {pct(row.move_pct)}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                    className="w-10 shrink-0 text-right font-mono tabular-nums"
                  >
                    {volumeText(row.rel_volume)}
                  </Text>
                </Box>
              )}
            </For>
          </Box>
        </Match>
      </Switch>
    </MonitorPanel>
  );
}

function CatalystNews(props: {
  className?: string;
  onRetry: () => void;
  scope: () => HomeCacheScope;
}) {
  const store = useCatalystToday();
  const rows = createMemo<CatalystRow[]>(() => {
    const all = store.data()?.rows ?? [];
    return readHomeDerived<CatalystRow[]>(
      "catalyst-news",
      props.scope(),
      newsFingerprint(all),
      () => all.filter((row) => (row.headline ?? "").trim() !== "").slice(0, 5),
    );
  });

  return (
    <MonitorPanel
      title="CATALYST NEWS"
      testId="monitor-catalyst-news"
      heading
      className={props.className}
    >
      <Switch>
        <Match when={store.error() && !store.data()}>
          <RegionError
            testId="monitor-news-error"
            message={store.error() ?? "NEWS UNAVAILABLE"}
            onRetry={props.onRetry}
          />
        </Match>
        <Match when={store.loading() && !store.data()}>
          <RegionLoading testId="monitor-news-loading" label="LOADING…" />
        </Match>
        <Match when={rows().length === 0}>
          <RegionNote testId="monitor-news-empty">NO HEADLINES</RegionNote>
        </Match>
        <Match when={true}>
          <Box className="flex min-h-0 flex-col divide-y divide-fin-border">
            <For each={rows()}>
              {(row) => {
                const url = () => (isSafeSourceUrl(row.source_url) ? row.source_url : null);
                return (
                  <Box
                    data-testid={`monitor-news-item-${row.symbol}`}
                    class="flex min-w-0 flex-col gap-0.5 px-2 py-1"
                  >
                    <Show
                      when={url()}
                      fallback={
                        <Text size="xs" className="min-w-0">
                          {row.headline}
                        </Text>
                      }
                    >
                      {(href) => (
                        <a
                          href={href()}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="min-w-0 text-xs leading-snug text-fin-text hover:text-fin-primary"
                        >
                          {row.headline}
                        </a>
                      )}
                    </Show>
                    <Text size="xs" c="dimmed" className="font-mono">
                      {row.source ?? "Source"} · {formatIstStamp(row.first_seen)}
                    </Text>
                  </Box>
                );
              }}
            </For>
          </Box>
        </Match>
      </Switch>
    </MonitorPanel>
  );
}

/** 42 / 34 / 24 of the track space: the radar needs the width to keep its
 * confirmation and score columns visible; ratios keep gutters in the viewport. */
const THREE_COLUMN_TEMPLATE = "minmax(0, 42fr) minmax(0, 34fr) minmax(0, 24fr)";
const TWO_COLUMN_TEMPLATE = "minmax(0, 1fr) minmax(0, 1fr)";
const ONE_COLUMN_TEMPLATE = "minmax(0, 1fr)";

export function HomeMonitorView(props: { market: HomeMarketDescriptor }) {
  const context = createMemo<DockPanelContext>(() => ({
    symbol: props.market.defaultSymbol,
    market: props.market.apiMarket,
    timeframe: "1m",
  }));
  // One catalyst lease for the whole view. A breakpoint swap unmounts every
  // region below; without a stable subscriber the shared store drops to zero,
  // aborts its poll and re-fetches the unchanged snapshot on every reflow.
  const catalyst = useCatalystToday();
  const scope = (): HomeCacheScope => ({
    session: catalyst.data()?.as_of?.slice(0, 10) ?? "unknown",
    universe: props.market.apiMarket,
    layout: "monitor",
  });
  const retry = () => {
    clearHomeDerivedCache();
    catalyst.refresh();
  };

  const wide = useMediaQuery("(min-width: 1200px)", false);
  const medium = useMediaQuery("(min-width: 700px)", false);
  const columns = () => (wide() ? 3 : medium() ? 2 : 1);
  const template = () =>
    columns() === 3
      ? THREE_COLUMN_TEMPLATE
      : columns() === 2
        ? TWO_COLUMN_TEMPLATE
        : ONE_COLUMN_TEMPLATE;

  return (
    <Box
      data-testid="home-monitor-view"
      data-columns={String(columns())}
      role="region"
      aria-label="Home monitor"
      tabindex="0"
      style={{
        "grid-template-columns": template(),
        "grid-template-rows": columns() === 1 ? "none" : "minmax(0, 1fr)",
      }}
      class="grid min-h-0 min-w-0 flex-1 gap-2 overflow-x-hidden overflow-y-auto"
    >
      <Switch>
        <Match when={columns() === 3}>
          <Box className="flex min-h-0 min-w-0 flex-col gap-2">
            <CatalystRegion className="flex-1" context={context} />
          </Box>
          <Box className="flex min-h-0 min-w-0 flex-col gap-2">
            <SectorPulse onRetry={retry} market={props.market} />
            <SectorLeaders className="min-h-0 flex-1" onRetry={retry} scope={scope} />
          </Box>
          <Box className="flex min-h-0 min-w-0 flex-col gap-2">
            <SessionPlan onRetry={retry} scope={scope} market={props.market} />
            <CatalystNews className="min-h-0 flex-1" onRetry={retry} scope={scope} />
          </Box>
        </Match>

        <Match when={columns() === 2}>
          <Box className="flex min-h-0 min-w-0 flex-col gap-2">
            <CatalystRegion className="min-h-[280px] flex-1" context={context} />
            <SectorLeaders className="min-h-[220px] flex-1" onRetry={retry} scope={scope} />
          </Box>
          <Box className="flex min-h-0 min-w-0 flex-col gap-2">
            <SectorPulse onRetry={retry} market={props.market} />
            <SessionPlan onRetry={retry} scope={scope} market={props.market} />
            <CatalystNews className="min-h-[220px] flex-1" onRetry={retry} scope={scope} />
          </Box>
        </Match>

        <Match when={columns() === 1}>
          <Box className="flex min-w-0 flex-col gap-2">
            <CatalystRegion className="min-h-[360px]" context={context} />
            <SectorPulse onRetry={retry} market={props.market} />
            <SectorLeaders className="min-h-[220px]" onRetry={retry} scope={scope} />
            <SessionPlan onRetry={retry} scope={scope} market={props.market} />
            <CatalystNews className="min-h-[220px]" onRetry={retry} scope={scope} />
          </Box>
        </Match>
      </Switch>
    </Box>
  );
}
