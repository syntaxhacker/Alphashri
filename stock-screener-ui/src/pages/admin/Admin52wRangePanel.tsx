import { createSignal, createMemo, onCleanup, Show } from "solid-js";
import { usePolling } from "@/hooks/usePolling";
import { Alert, Badge, Box, Button, Checkbox, Loader, Progress, Stack, Text } from "@/ui";
import { ToolbarRow } from "@/ui";
import { Icon } from "../../components/common/Icons";
import { useAuth } from "../../components/auth/AuthProvider";
import { CompactPanel, CompactStat, CompactStatGrid } from "../../components/common/compact";
import type { Week52RangeAdminStatus } from "../../types/admin";

import { API_BASE } from "@/api/config";

const MONO = "font-mono tabular-nums text-ui-micro";

function formatDateTime(isoString: string): string {
  try {
    const date = new Date(isoString);
    return date.toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return isoString;
  }
}

function formatRelative(isoString: string): string {
  try {
    const diffMs = Date.now() - new Date(isoString).getTime();
    const sec = Math.round(diffMs / 1000);
    if (sec < 60) return `${Math.max(0, sec)}s ago`;
    const min = Math.round(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.round(hr / 24);
    return `${day}d ago`;
  } catch {
    return "";
  }
}

function releaseStatusLabel(
  status: string | null | undefined,
  syncing: boolean,
  hasSync: boolean,
): string {
  if (syncing) return "Syncing";
  if (!hasSync) return "Never";
  if (status === "failed") return "Failed";
  return "Synced";
}

function releaseStatusColor(label: string): "success" | "warning" | "error" | "secondary" {
  if (label === "Synced") return "success";
  if (label === "Syncing") return "warning";
  if (label === "Failed") return "error";
  return "secondary";
}

export function Admin52wRangePanel() {
  const { fetchWithAuth } = useAuth();
  const [data, setData] = createSignal<Week52RangeAdminStatus | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [starting, setStarting] = createSignal(false);
  const [clearing, setClearing] = createSignal(false);
  const [syncing, setSyncing] = createSignal(false);
  const [syncResult, setSyncResult] = createSignal<string | null>(null);
  const [syncError, setSyncError] = createSignal<string | null>(null);
  const [syncedAt, setSyncedAt] = createSignal<string | null>(null);
  const [fullRefresh, setFullRefresh] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let loaded = false;
  let statusController: AbortController | null = null;

  const fetchStatus = async () => {
    statusController?.abort();
    const controller = new AbortController();
    statusController = controller;
    if (!loaded) setLoading(true);
    setError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/levels/status`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `HTTP ${res.status}`);
      }
      setData(await res.json());
      loaded = true;
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  onCleanup(() => statusController?.abort());

  const startBatch = async () => {
    setStarting(true);
    setError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/levels/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          skip_existing: !fullRefresh(),
          full_refresh: fullRefresh(),
          redis: true,
          limit: 0,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `HTTP ${res.status}`);
      }
      await fetchStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start");
    } finally {
      setStarting(false);
    }
  };

  const syncReleaseAssets = async () => {
    setSyncing(true);
    setSyncResult(null);
    setSyncError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/release-sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.detail || `HTTP ${res.status}`);
      if (body.synced_at) setSyncedAt(body.synced_at);
      const parts: string[] = [];
      if (body.release) {
        const week52 = body.release.week52_dates?.length ?? 0;
        const agri = body.release.agri_dates?.length ?? 0;
        parts.push(week52 ? `52W: ${week52} day(s)` : "52W: current");
        if (agri) parts.push(`agri: ${agri} day(s)`);
      }
      if (body.levels) {
        const levels = body.levels;
        parts.push(
          levels.status === "applied"
            ? `levels: ${levels.symbols ?? "?"} symbols`
            : `levels: ${levels.status}`,
        );
      }
      if (body.errors?.length) parts.push(`${body.errors.length} error(s)`);
      setSyncResult(parts.join(" · ") || "Release assets are current");
      await fetchStatus();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : "Failed to sync release assets");
    } finally {
      setSyncing(false);
    }
  };

  const clearAction = async (clearDb: boolean) => {
    const msg = clearDb
      ? "Clear the LevelBook 52W fields on all rows + Redis cache + screener cache?"
      : "Clear the Redis LevelBook 52W cache + screener cache? LevelBook 52W fields stay.";
    if (!window.confirm(msg)) return;
    setClearing(true);
    setError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/levels/cache?clear_db=${clearDb}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `HTTP ${res.status}`);
      }
      await fetchStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear");
    } finally {
      setClearing(false);
    }
  };

  usePolling(fetchStatus, 5000, {
    immediate: true,
    skipIfRunning: true,
    pauseWhenHidden: true,
  });

  const vm = createMemo(() => {
    const d = data();
    const job = d?.job;
    const db = d?.database;
    const running = job?.status === "running";
    const stale = !running && job?.status === "idle" && job?.stale;
    const progress =
      job?.progress_pct ??
      (job?.total && job?.processed ? Math.round((100 * job.processed) / job.total) : 0);
    return { job, db, running, stale, progress, d };
  });

  const release = () => data()?.release_sync ?? null;
  const releaseHasSync = () => !!release()?.last_synced_at;
  const releaseLabel = () =>
    releaseStatusLabel(release()?.status ?? null, syncing(), releaseHasSync());
  const releaseLastSynced = () => syncedAt() || release()?.last_synced_at || null;

  return (
    <Show
      when={!loading() || data()}
      fallback={
        <Box data-testid="admin-52w-loading" className="flex items-center gap-1 p-1">
          <Loader size="xs" />
          <Text size="xs" c="dimmed">
            Loading LevelBook refresh status…
          </Text>
        </Box>
      }
    >
      <Stack gap={4} className="h-full min-h-0 overflow-auto" data-testid="admin-52w-range-panel">
        <CompactStatGrid cols={3} spacing={4}>
          <CompactStat dense label="DB rows" value={vm().db?.db_row_count ?? "—"} />
          <CompactStat
            dense
            label="Coverage"
            value={vm().db?.coverage_pct != null ? `${vm().db!.coverage_pct}%` : "—"}
            hint={`${vm().db?.db_row_count ?? 0} / ${vm().db?.expected_universe ?? "?"} EQ`}
          />
          <CompactStat dense label="Expected EQ" value={vm().db?.expected_universe ?? "—"} />
        </CompactStatGrid>

        <CompactPanel title="LevelBook refresh status" flush>
          <ToolbarRow gap={4} className="px-1 py-[2px]">
            <Text size="xs" c="dimmed">
              Job:
            </Text>
            <Badge
              size="xs"
              color={
                vm().running
                  ? "warning"
                  : vm().stale
                    ? "warning"
                    : vm().job?.status === "completed"
                      ? "success"
                      : vm().job?.status === "failed"
                        ? "error"
                        : "secondary"
              }
              variant="light"
            >
              {vm().job?.status}
              {vm().stale ? " — stale" : ""}
            </Badge>
            <Show when={vm().job?.elapsed_sec != null && !vm().running}>
              <Text size="xs" c="dimmed" class={MONO}>
                {vm().job?.elapsed_sec}s
              </Text>
            </Show>
            <Show when={vm().job?.finished_at && !vm().running}>
              <Text size="xs" c="dimmed" class={MONO}>
                · {formatDateTime(vm().job!.finished_at!)}
              </Text>
            </Show>
          </ToolbarRow>
        </CompactPanel>

        <CompactPanel title="Release sync" flush>
          <Stack gap={2} className="px-1 py-[2px]">
            <ToolbarRow gap={4} wrap={false} justify="space-between">
              <Box className="min-w-0">
                <Text size="xs" fw={600}>
                  Last synced
                </Text>
                <Text
                  size="xs"
                  c="dimmed"
                  class={MONO}
                  data-testid="admin-release-sync-last-synced"
                >
                  {releaseLastSynced()
                    ? `${formatRelative(releaseLastSynced()!)} · ${formatDateTime(releaseLastSynced()!)}`
                    : "Never"}
                </Text>
              </Box>
              <Badge
                size="xs"
                color={releaseStatusColor(releaseLabel())}
                variant="light"
                data-testid="admin-release-sync-status"
              >
                {releaseLabel()}
              </Badge>
            </ToolbarRow>

            <Text size="xs" c="dimmed">
              Pull the newest published agri/52W assets and the daily LevelBook snapshot. Automatic
              watcher every 15 min.
            </Text>

            <Box
              className="rounded border border-fin-border/60 p-1"
              data-testid="admin-release-sync-applied"
            >
              <Text size="xs" fw={500}>
                Applied
              </Text>
              <Text size="xs" c="dimmed" class={MONO}>
                LevelBook: {release()?.levels_as_of ?? "—"}
                {release()?.levels_symbols != null ? ` · ${release()!.levels_symbols} symbols` : ""}
              </Text>
              <Text size="xs" c="dimmed" class={MONO}>
                52W:{" "}
                {(release()?.week52_dates ?? []).length
                  ? release()!.week52_dates!.join(", ")
                  : "current"}
              </Text>
              <Text size="xs" c="dimmed" class={MONO}>
                Agri:{" "}
                {(release()?.agri_dates ?? []).length ? release()!.agri_dates!.join(", ") : "none"}
              </Text>
              <Show when={(release()?.errors ?? []).length > 0}>
                <Text size="xs" c="error" class={MONO}>
                  Errors: {(release()!.errors ?? []).join("; ")}
                </Text>
              </Show>
            </Box>

            <ToolbarRow gap={4} wrap data-testid="admin-release-sync-toolbar">
              <Button
                size="xs"
                variant="light"
                leftSection={<Icon name="refresh" size={12} />}
                onClick={syncReleaseAssets}
                loading={syncing()}
                disabled={syncing()}
                data-testid="admin-release-sync"
              >
                {syncing() ? "Syncing…" : "Sync release assets"}
              </Button>
              <Show when={syncing()}>
                <Box className="min-w-[120px] flex-1" data-testid="admin-release-sync-progress">
                  <Progress value={45} size="sm" animated striped />
                </Box>
              </Show>
              <Show when={syncResult()}>
                <Text size="xs" c="dimmed" class={MONO} data-testid="admin-release-sync-result">
                  {syncResult()}
                </Text>
              </Show>
            </ToolbarRow>
            <Show when={syncError()}>
              <Alert color="error" data-testid="admin-release-sync-error">
                {syncError()}
              </Alert>
            </Show>
            <Show when={syncing()}>
              <Alert color="warning" data-testid="admin-release-sync-syncing">
                Syncing release assets…
              </Alert>
            </Show>
          </Stack>
        </CompactPanel>

        <ToolbarRow gap={4} justify="space-between" wrap data-testid="admin-52w-toolbar">
          <ToolbarRow gap={4} wrap>
            <Show
              when={vm().running}
              fallback={
                <Button
                  size="xs"
                  leftSection={<Icon name="player-play" size={12} />}
                  onClick={startBatch}
                  loading={starting()}
                  data-testid="admin-52w-run"
                >
                  LevelBook refresh
                </Button>
              }
            >
              <Button
                size="xs"
                leftSection={<Icon name="player-play" size={12} />}
                onClick={startBatch}
                loading={starting()}
                disabled
                data-testid="admin-52w-run"
              >
                LevelBook refresh
              </Button>
            </Show>
            <Show
              when={vm().running}
              fallback={
                <Button
                  size="xs"
                  variant="filled"
                  color="warning"
                  leftSection={<Icon name="trash" size={12} />}
                  onClick={() => clearAction(false)}
                  loading={clearing()}
                >
                  Clear LevelBook cache
                </Button>
              }
            >
              <Button
                size="xs"
                variant="filled"
                color="warning"
                leftSection={<Icon name="trash" size={12} />}
                onClick={() => clearAction(false)}
                loading={clearing()}
                disabled
              >
                Clear LevelBook cache
              </Button>
            </Show>
            <Show
              when={vm().running}
              fallback={
                <Button
                  size="xs"
                  variant="filled"
                  color="error"
                  leftSection={<Icon name="trash" size={12} />}
                  onClick={() => clearAction(true)}
                  loading={clearing()}
                >
                  Clear LevelBook cache + DB
                </Button>
              }
            >
              <Button
                size="xs"
                variant="filled"
                color="error"
                leftSection={<Icon name="trash" size={12} />}
                onClick={() => clearAction(true)}
                loading={clearing()}
                disabled
              >
                Clear LevelBook cache + DB
              </Button>
            </Show>
          </ToolbarRow>
          <ToolbarRow gap={4} wrap>
            <Checkbox
              label="Full refresh (~2466 EQ symbols, no skip-existing)"
              checked={fullRefresh()}
              onChange={(checked) => setFullRefresh(checked)}
              data-testid="admin-52w-full-refresh"
              size="xs"
            />
            <Button
              size="xs"
              variant="light"
              leftSection={<Icon name="refresh" size={12} />}
              onClick={fetchStatus}
              loading={loading()}
              style={{ height: "24px" }}
            >
              Refresh
            </Button>
          </ToolbarRow>
        </ToolbarRow>

        <Show when={error()}>
          <Alert color="error" data-testid="admin-52w-error">
            {error()}
          </Alert>
        </Show>

        <Show when={vm().running}>
          <CompactPanel title="Refresh progress" flush>
            <Stack gap={2} className="px-1 py-[2px]">
              <ToolbarRow gap={4} justify="space-between" wrap={false}>
                <Text size="xs" fw={500}>
                  LevelBook refresh progress
                </Text>
                <Text size="xs" c="dimmed" class={MONO}>
                  {vm().job?.processed ?? 0} / {vm().job?.total ?? "?"} · ok {vm().job?.ok ?? 0} ·
                  fail {vm().job?.failed ?? 0} · skip {vm().job?.skipped ?? 0}
                </Text>
              </ToolbarRow>
              <Progress value={vm().progress} size="sm" animated />
              <Show when={vm().job?.last_symbol}>
                <Text size="xs" c="dimmed" class={MONO}>
                  Last: {vm().job?.last_symbol}
                </Text>
              </Show>
              <Show when={vm().job?.message}>
                <Text size="xs" c="dimmed">
                  {vm().job?.message}
                </Text>
              </Show>
            </Stack>
          </CompactPanel>
        </Show>

        <Show when={!vm().running && vm().job?.status === "completed"}>
          <Alert color="success" data-testid="admin-52w-completed">
            <Text size="xs">LevelBook updated</Text>
            <Show when={vm().job?.elapsed_sec != null}>
              <Text size="xs" c="dimmed">
                in {vm().job!.elapsed_sec}s
              </Text>
            </Show>
            <Show when={vm().job?.message}>
              <Text size="xs" c="dimmed">
                {vm().job?.message}
              </Text>
            </Show>
          </Alert>
        </Show>

        <Show when={!vm().running && vm().job?.status === "failed"}>
          <Alert color="error" data-testid="admin-52w-failed">
            <Text size="xs">LevelBook refresh failed</Text>
            <Text size="xs">
              {String(vm().job?.error || vm().job?.message || "").slice(0, 300)}
            </Text>
          </Alert>
        </Show>

        <Show when={vm().db?.db_latest_updated_at || (vm().d?.run_hint && !vm().running)}>
          <Box className="mt-auto flex flex-col gap-1" data-testid="admin-52w-footer">
            <Show when={vm().db?.db_latest_updated_at}>
              <Text size="xs" c="dimmed" class={MONO} data-testid="admin-52w-latest-update">
                Latest DB update: {formatDateTime(vm().db!.db_latest_updated_at!)}
              </Text>
            </Show>
            <Show when={vm().d?.run_hint && !vm().running}>
              <Text size="xs" c="dimmed" class={MONO}>
                CLI: {vm().d?.run_hint}
              </Text>
            </Show>
          </Box>
        </Show>
      </Stack>
    </Show>
  );
}
