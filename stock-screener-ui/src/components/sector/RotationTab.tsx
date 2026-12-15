import { Show, Switch, Match, For, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Loader,
  SegmentedControl,
  Select,
  Text,
  ToolbarRow,
} from "@/ui";
import { CompactPanel } from "@/components/common/compact";
import { IconRefresh } from "../screener/icons";
import { NEGATIVE, POSITIVE, WARNING } from "@/ui/palette";
import type {
  RotationKind,
  RotationPeriod,
  RotationRow,
  RotationStatus,
} from "../../types/rotation";
import type { RotationOverviewResponse } from "../../types/rotation";
import {
  ROTATION_KIND_OPTIONS,
  ROTATION_KINDS,
  ROTATION_PERIODS,
  ROTATION_PERIOD_OPTIONS,
  ROTATION_STATUS_ORDER,
} from "../../types/rotation";
import { fetchRotationOverview } from "../../api/rotation";
import { formatTimeOnly } from "../../utils/ui-helpers";
import { formatSectorPercentage as formatPercentage } from "./sectorUtils";
import { RotationRrg } from "./RotationRrg";
import { RotationBoard } from "./RotationBoard";
import { RotationDetail } from "./RotationDetail";
import { ThemeMembersDrawer } from "./ThemeMembersDrawer";
import { ROTATION_STATUS_LABELS, ROTATION_STATUS_COLORS_PANEL } from "./rotationStatus";

const MIN_OPTIONS = [1, 3, 5, 10].map((value) => ({
  label: `≥ ${value}`,
  value: String(value),
}));

const MIN_MEMBERS = [1, 3, 5, 10] as const;

const ROTATION_FETCH_TIMEOUT_MS = 15_000;

function readEnum<T extends string>(key: string, allowed: T[], fallback: T): T {
  if (typeof window === "undefined") return fallback;
  const value = new URLSearchParams(window.location.search).get(key);
  return value && allowed.includes(value as T) ? (value as T) : fallback;
}

function readNumber(key: string, allowed: readonly number[], fallback: number): number {
  if (typeof window === "undefined") return fallback;
  const value = Number(new URLSearchParams(window.location.search).get(key));
  return allowed.includes(value) ? value : fallback;
}

function readGroup(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("group");
}

function writeParams(patch: Record<string, string | null>): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === "") url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
}

// Inline Solid twins of src/hooks/useRotationUrlState and useRotationData —
// both are still React in hooks/ (another owner), so they cannot be imported.
function useRotationUrlState() {
  const [kind, setKindState] = createSignal<RotationKind>(readEnum("kind", ROTATION_KINDS, "sector"));
  const [period, setPeriodState] = createSignal<RotationPeriod>(readEnum("period", ROTATION_PERIODS, "1M"));
  const [minMembers, setMinMembersState] = createSignal<number>(readNumber("min", MIN_MEMBERS, 3));
  const [selectedId, setSelectedIdState] = createSignal<string | null>(readGroup());

  const setKind = (next: RotationKind) => {
    setKindState(next);
    setSelectedIdState(null);
    writeParams({ kind: next, group: null });
  };

  const setPeriod = (next: RotationPeriod) => {
    setPeriodState(next);
    writeParams({ period: next });
  };

  const setMinMembers = (next: number) => {
    const safe = MIN_MEMBERS.includes(next as (typeof MIN_MEMBERS)[number]) ? next : 3;
    setMinMembersState(safe);
    writeParams({ min: String(safe) });
  };

  const setSelectedId = (next: string | null) => {
    setSelectedIdState(next);
    writeParams({ group: next });
  };

  return { kind, period, minMembers, selectedId, setKind, setPeriod, setMinMembers, setSelectedId };
}

function useRotationData(market: () => "india" | "america", kind: () => RotationKind) {
  const [data, setData] = createSignal<RotationOverviewResponse | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [version, setVersion] = createSignal(0);

  createEffect(() => {
    const m = market();
    const k = kind();
    void version();
    const controller = new AbortController();
    let timedOut = false;
    // A hung upstream must lose the race too: aborting alone never settles
    // a fetch that ignores the signal, leaving this section loading forever.
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("Rotation fetch timed out"));
      }, ROTATION_FETCH_TIMEOUT_MS);
    });
    onCleanup(() => {
      controller.abort();
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    });
    setLoading(true);
    setError(null);
    Promise.race([
      fetchRotationOverview({
        market: m,
        kind: k,
        minMembers: 1,
        limit: 48,
        signal: controller.signal,
      }),
      timeout,
    ])
      .then((response) => {
        if (!timedOut && controller.signal.aborted) return;
        setData(response);
      })
      .catch((err: unknown) => {
        if (!timedOut && controller.signal.aborted) return;
        setError(
          timedOut
            ? "Rotation fetch timed out"
            : err instanceof Error
              ? err.message
              : "Failed to load rotation data",
        );
        setData(null);
      })
      .finally(() => {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
        if (!timedOut && controller.signal.aborted) return;
        setLoading(false);
      });
  });

  const refresh = () => setVersion((v) => v + 1);

  return { data, loading, error, refresh };
}

function Divider() {
  return <Box className="h-3 w-px shrink-0 bg-fin-border" />;
}

function StripLabel(props: { children: JSX.Element }) {
  return (
    <Text
      c="dimmed"
      className="text-ui-micro font-bold tracking-[0.5px] uppercase"
    >
      {props.children}
    </Text>
  );
}

function regimeTone(label: string): string {
  const upper = label.toUpperCase();
  if (upper.includes("OFF")) return NEGATIVE;
  if (upper.includes("ON")) return POSITIVE;
  return WARNING;
}

export function RotationTab(props: { market: "india" | "america" }) {
  const market = () => props.market;
  const { kind, period, minMembers, selectedId, setKind, setPeriod, setMinMembers, setSelectedId } =
    useRotationUrlState();
  const { data, loading, error, refresh } = useRotationData(market, kind);

  const [membersRow, setMembersRow] = createSignal<RotationRow | null>(null);
  // Board checkboxes hide groups from the RRG only; the board stays complete.
  const [hiddenIds, setHiddenIds] = createSignal<ReadonlySet<string>>(new Set<string>());
  const toggleVisible = (id: string) =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const handleKind = (next: RotationKind) => {
    setKind(next);
    setHiddenIds(new Set<string>());
  };

  const visible = createMemo(() =>
    (data()?.rows ?? []).filter((row) => row.members >= minMembers()),
  );

  const selectedRow = createMemo(
    () => visible().find((row) => row.id === selectedId()) ?? visible()[0] ?? null,
  );

  const counts = createMemo(() => {
    const base: Record<RotationStatus, number> = {
      booming: 0,
      heating: 0,
      cooling: 0,
      dumping: 0,
      neutral: 0,
    };
    for (const row of visible()) base[row.status] += 1;
    return base;
  });

  const regime = () => data()?.regime ?? null;
  const updatedAt = () => (data()?.last_updated ? formatTimeOnly(data()!.last_updated!) : "");
  const selectedRowId = () => selectedRow()?.id ?? null;

  return (
    <Box
      data-testid="rotation-tab"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-fin-bg"
    >
      <ToolbarRow
        gap={8}
        data-testid="rotation-toolbar"
        className="flex-wrap"
        style={{
          padding: "4px 10px",
          "min-height": "34px",
          "row-gap": "4px",
          "border-bottom": "1px solid var(--color-fin-border)",
          "flex-shrink": 0,
        }}
      >
        <Text fw={700} className="text-ui-micro whitespace-nowrap">
          Rotation
        </Text>
        <SegmentedControl
          value={kind()}
          onChange={(value) => handleKind(value as RotationKind)}
          data={ROTATION_KIND_OPTIONS}
          size="xs"
          data-testid="rotation-kind"
        />
        <SegmentedControl
          value={period()}
          onChange={(value) => setPeriod(value as RotationPeriod)}
          data={ROTATION_PERIOD_OPTIONS}
          size="xs"
          data-testid="rotation-period"
        />
        <StripLabel>Min</StripLabel>
        <Select
          value={String(minMembers())}
          onChange={(value) => setMinMembers(Number(value ?? 1))}
          data={MIN_OPTIONS}
          size="xs"
          w={74}
          aria-label="Minimum members"
          data-testid="rotation-min-members"
        />
        <Box className="flex-1 min-w-[8px]" />
        <Show when={loading() && data()}>
          <Box className="flex items-center gap-1">
            <Loader size="xs" />
            <Text c="dimmed" className="text-ui-micro">
              Updating
            </Text>
          </Box>
        </Show>
        <Show when={updatedAt()}>
          <Text c="dimmed" className="text-ui-micro whitespace-nowrap font-mono tabular-nums">
            {updatedAt()}
          </Text>
        </Show>
        <ActionIcon
          variant="subtle"
          size="sm"
          aria-label="Refresh rotation data"
          onClick={refresh}
          data-testid="rotation-refresh"
        >
          <IconRefresh size={14} />
        </ActionIcon>
      </ToolbarRow>

      <Show when={regime()}>
        {(regimeAcc) => (
          <Box
            data-testid="rotation-regime"
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 min-h-[26px] shrink-0 border-b border-fin-border"
          >
            <Box className="flex items-center gap-1 min-w-0">
              <StripLabel>{regimeAcc().benchmark}</StripLabel>
              <Text
                c={regimeAcc().benchmark_change >= 0 ? "success" : "error"}
                fw={600}
                className="text-ui-micro tabular-nums font-mono"
              >
                {formatPercentage(regimeAcc().benchmark_change)}
              </Text>
            </Box>
            <Show when={regimeAcc().vix != null}>
              <>
                <Divider />
                <Box className="flex items-center gap-1">
                  <StripLabel>VIX</StripLabel>
                  <Text className="text-ui-micro tabular-nums font-mono">
                    {regimeAcc().vix!.toFixed(2)}
                  </Text>
                  <Show when={regimeAcc().vix_change != null}>
                    <Text
                      c={regimeAcc().vix_change! <= 0 ? "success" : "error"}
                      fw={600}
                      className="text-ui-micro tabular-nums font-mono"
                    >
                      {formatPercentage(regimeAcc().vix_change!)}
                    </Text>
                  </Show>
                </Box>
              </>
            </Show>
            <Divider />
            <Box className="flex items-center gap-1">
              <StripLabel>Breadth</StripLabel>
              <Text className="text-ui-micro tabular-nums font-mono">
                {regimeAcc().breadth.toFixed(0)}%
              </Text>
            </Box>
            <Divider />
            <Box className="flex items-center gap-1">
              <Box
                className="size-[6px] rounded-full shrink-0"
                style={{ "background-color": regimeTone(regimeAcc().label) }}
              />
              <Text
                fw={700}
                className="text-ui-micro tracking-[0.6px] uppercase"
                style={{ color: regimeTone(regimeAcc().label) }}
              >
                {regimeAcc().label}
              </Text>
            </Box>
            <Box className="flex-1" />
            <Box className="flex items-center gap-[10px]">
              <For each={ROTATION_STATUS_ORDER}>
                {(status) => (
                  <Box className="flex items-center gap-1">
                    <Box
                      className="size-[5px] rounded-full shrink-0"
                      style={{ "background-color": ROTATION_STATUS_COLORS_PANEL[status] }}
                    />
                    <Text c="dimmed" className="text-ui-micro font-bold tracking-[0.3px]">
                      {ROTATION_STATUS_LABELS[status].short}
                    </Text>
                    <Text className="text-ui-micro font-semibold tabular-nums font-mono">
                      {counts()[status]}
                    </Text>
                  </Box>
                )}
              </For>
            </Box>
          </Box>
        )}
      </Show>

      <Switch>
        <Match when={error()}>
          <Box
            data-testid="rotation-error"
            className="flex-1 min-h-0 flex items-center justify-center p-2"
          >
            <Box
              className="w-full max-w-[520px] flex flex-col gap-2"
            >
              <Alert color="error" title="Rotation data unavailable">
                {error()}
              </Alert>
              <Box>
                <Button variant="outline" size="xs" onClick={refresh}>
                  Retry
                </Button>
              </Box>
            </Box>
          </Box>
        </Match>
        <Match when={loading() || !data()}>
          <Box
            data-testid="rotation-loading"
            className="flex-1 min-h-0 flex items-center justify-center gap-2"
          >
            <Loader size="sm" />
            <Text size="xs" c="dimmed">
              Loading rotation…
            </Text>
          </Box>
        </Match>
        <Match when={visible().length === 0}>
          <Box
            data-testid="rotation-empty"
            className="flex-1 min-h-0 flex items-center justify-center p-2"
          >
            <Text size="xs" c="dimmed">
              No {kind()} groups with at least {minMembers()} members.
            </Text>
          </Box>
        </Match>
        <Match when={true}>
          {/* Direction A: RRG left (~62%) + board right (~38%), detail as a
              bottom strip inside the board panel. The multi-period matrix is
              intentionally not mounted in this tab (follow-up slot). */}
          <Box
            data-testid="rotation-grid"
            className="flex-1 min-h-0 min-w-0 grid gap-[2px] p-[2px] overflow-x-hidden overflow-y-auto lg:overflow-hidden grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]"
          >
            <CompactPanel
              testId="rotation-rrg-panel"
              scrollable
              flush
              padded={false}
              className="min-h-0"
              title={
                <Text className="text-ui-micro font-bold uppercase tracking-[0.5px] text-fin-text-muted">
                  Relative rotation
                </Text>
              }
              description={
                <Text className="text-ui-micro text-fin-text-muted">
                  RS 1M vs momentum · 50 = benchmark · selected trail only
                </Text>
              }
            >
              <Box
                data-testid="rotation-rrg-body"
                className="flex min-h-[440px] w-full min-w-0 flex-1 flex-col lg:min-h-0"
              >
                <RotationRrg
                  rows={visible()}
                  selectedId={selectedRowId()}
                  onSelect={setSelectedId}
                  hiddenIds={hiddenIds()}
                />
              </Box>
            </CompactPanel>
            <CompactPanel
              testId="rotation-board-panel"
              scrollable
              flush
              padded={false}
              className="min-h-0"
              title={
                <Text className="text-ui-micro font-bold uppercase tracking-[0.5px] text-fin-text-muted">
                  Rotation board
                </Text>
              }
              description={<Text className="text-ui-micro text-fin-text-muted">return · {period()} — RRG always RS 1M</Text>}
            >
              <Box className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                <RotationBoard
                  rows={visible()}
                  selectedId={selectedRowId()}
                  onSelect={setSelectedId}
                  period={period()}
                  hiddenIds={hiddenIds()}
                  onToggleVisible={toggleVisible}
                />
                <Box
                  data-testid="rotation-detail-strip"
                  className="shrink-0 border-t border-fin-border"
                >
                  <Box
                    data-testid="rotation-detail-body"
                    className="flex w-full min-w-0 flex-col"
                  >
                    <RotationDetail row={selectedRow()} onOpenMembers={(row) => setMembersRow(row)} />
                  </Box>
                </Box>
              </Box>
            </CompactPanel>
          </Box>
        </Match>
      </Switch>

      <ThemeMembersDrawer
        open={membersRow() !== null}
        slug={membersRow()?.slug ?? null}
        name={membersRow()?.name ?? ""}
        onClose={() => setMembersRow(null)}
      />
    </Box>
  );
}
