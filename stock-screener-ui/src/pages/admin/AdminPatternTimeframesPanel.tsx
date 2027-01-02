import { Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import type { TableColumnDef } from "../../components/common/TanStackTable";
import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Loader,
  NumberInput,
  Select,
  Switch,
  Text,
  ToolbarRow,
} from "@/ui";
import { Icon } from "../../components/common/Icons";
import { useAuth } from "../../components/auth/AuthProvider";
import { TanStackTable } from "../../components/common/TanStackTable";
import {
  addAdminPatternTimeframe,
  deleteAdminPatternTimeframe,
  fetchAdminPatternTimeframes,
  reorderAdminPatternTimeframes,
  setAdminPatternTimeframeEnabled,
} from "../../api/adminPatternTimeframes";
import type { AdminPatternTimeframe } from "../../types/admin";

const UNIT_OPTIONS = [
  { value: "m", label: "minutes", multiplier: 1 },
  { value: "h", label: "hours", multiplier: 60 },
  { value: "D", label: "days", multiplier: 1440 },
  { value: "W", label: "weeks", multiplier: 10080 },
  { value: "M", label: "months", multiplier: 43200 },
] as const;

const UNIT_DATA = UNIT_OPTIONS.map(({ value, label }) => ({ value, label }));
const SOURCE_AUTO = "auto";

const MONO = "font-mono tabular-nums";

export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "—";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return formatExactUnit(minutes, 60, "h");
  if (minutes < 10080) return formatExactUnit(minutes, 1440, "D");
  if (minutes < 43200) return formatExactUnit(minutes, 10080, "W");
  return formatExactUnit(minutes, 43200, "M");
}

function formatUnits(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatExactUnit(minutes: number, unitMinutes: number, suffix: string): string {
  const value = minutes / unitMinutes;
  const formatted = formatUnits(value);
  if (Number(formatted) === value) return `${formatted} ${suffix}`;

  const hours = minutes / 60;
  const formattedHours = formatUnits(hours);
  return Number(formattedHours) === hours ? `${formattedHours} h` : `${minutes} min`;
}

function cell(align: "left" | "right" | "center", children: JSX.Element) {
  const justify =
    align === "right" ? "justify-end" : align === "center" ? "justify-center" : "justify-start";
  return <Box className={`flex items-center gap-1 ${justify}`}>{children}</Box>;
}

export function AdminPatternTimeframesPanel() {
  const { fetchWithAuth } = useAuth();
  const [timeframes, setTimeframes] = createSignal<AdminPatternTimeframe[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [savingId, setSavingId] = createSignal<string | null>(null);
  const [reordering, setReordering] = createSignal(false);
  const [amount, setAmount] = createSignal<number | string>("");
  const [unit, setUnit] = createSignal<string>("m");
  const [sourceTf, setSourceTf] = createSignal<string>(SOURCE_AUTO);
  const [adding, setAdding] = createSignal(false);
  const [addError, setAddError] = createSignal<string | null>(null);
  const [deletingId, setDeletingId] = createSignal<string | null>(null);
  let mounted = true;
  let loadGeneration = 0;

  const mutationPending = () =>
    loading() || savingId() !== null || reordering() || adding() || deletingId() !== null;

  onCleanup(() => {
    mounted = false;
    loadGeneration += 1;
  });

  const loadTimeframes = async () => {
    const generation = ++loadGeneration;
    const isCurrent = () => mounted && generation === loadGeneration;
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await fetchAdminPatternTimeframes(fetchWithAuth);
      if (isCurrent()) setTimeframes(rows);
    } catch (err) {
      if (isCurrent()) setLoadError(err instanceof Error ? err.message : "Failed to load timeframes");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  onMount(() => {
    void loadTimeframes();
  });

  const updateRow = (id: string, patch: Partial<AdminPatternTimeframe>) => {
    setTimeframes((prev) => prev.map((tf) => (tf.id === id ? { ...tf, ...patch } : tf)));
  };

  const handleToggle = async (timeframe: AdminPatternTimeframe, enabled: boolean) => {
    if (mutationPending()) return;
    setActionError(null);
    setSavingId(timeframe.id);
    updateRow(timeframe.id, { enabled });
    try {
      const updated = await setAdminPatternTimeframeEnabled(fetchWithAuth, timeframe.id, enabled);
      if (!mounted) return;
      updateRow(timeframe.id, updated);
    } catch (err) {
      if (!mounted) return;
      updateRow(timeframe.id, { enabled: timeframe.enabled });
      setActionError(err instanceof Error ? err.message : "Failed to update timeframe");
    } finally {
      if (mounted && savingId() === timeframe.id) setSavingId(null);
    }
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    if (mutationPending()) return;
    const target = index + direction;
    const current = timeframes();
    if (target < 0 || target >= current.length) return;
    setActionError(null);
    setReordering(true);
    const previous = current;
    const next = [...current];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    const reordered = next.map((tf, i) => ({ ...tf, sort_order: i }));
    setTimeframes(reordered);
    try {
      const updated = await reorderAdminPatternTimeframes(
        fetchWithAuth,
        reordered.map((tf) => tf.id),
      );
      if (!mounted) return;
      if (updated.length > 0) setTimeframes(updated);
    } catch (err) {
      if (!mounted) return;
      setTimeframes(previous);
      setActionError(err instanceof Error ? err.message : "Failed to reorder timeframes");
    } finally {
      if (mounted) setReordering(false);
    }
  };

  const multiplier = () => UNIT_OPTIONS.find((option) => option.value === unit())?.multiplier ?? 1;
  const amountValue = () => {
    const a = amount();
    return typeof a === "number" ? a : Number.NaN;
  };
  const validAmount = () => Number.isInteger(amountValue()) && amountValue() >= 1;
  const minutes = () => (validAmount() ? amountValue() * multiplier() : 0);
  const targetId = () => (validAmount() ? `${amountValue()}${unit()}` : "");
  const duplicateId = () => targetId() !== "" && timeframes().some((tf) => tf.id === targetId());
  const canAdd = () =>
    targetId() !== "" && !duplicateId() && !mutationPending() && !loadError();

  const sourceOptions = createMemo(() => {
    if (targetId() === "") return [];
    const mins = minutes();
    const candidates = timeframes()
      .filter((tf) => tf.native && tf.minutes < mins && mins % tf.minutes === 0)
      .sort((a, b) => b.minutes - a.minutes)
      .map((tf) => ({ value: tf.id, label: tf.label }));
    return candidates.length === 0 ? [] : [{ value: SOURCE_AUTO, label: "Auto" }, ...candidates];
  });

  const effectiveSource = () =>
    sourceOptions().some((option) => option.value === sourceTf()) ? sourceTf() : SOURCE_AUTO;

  const handleAdd = async () => {
    if (!canAdd()) return;
    setAddError(null);
    setActionError(null);
    setAdding(true);
    try {
      const row = await addAdminPatternTimeframe(fetchWithAuth, {
        id: targetId(),
        label: targetId(),
        minutes: minutes(),
        ...(effectiveSource() === SOURCE_AUTO ? {} : { source_tf: effectiveSource() }),
      });
      if (!mounted) return;
      setTimeframes((prev) => [...prev, row]);
      setAmount("");
      setSourceTf(SOURCE_AUTO);
    } catch (err) {
      if (!mounted) return;
      setAddError(err instanceof Error ? err.message : "Failed to add timeframe");
    } finally {
      if (mounted) setAdding(false);
    }
  };

  const handleDelete = async (timeframe: AdminPatternTimeframe) => {
    if (mutationPending()) return;
    setActionError(null);
    setAddError(null);
    setDeletingId(timeframe.id);
    const previous = timeframes();
    setTimeframes((prev) => prev.filter((tf) => tf.id !== timeframe.id));
    try {
      await deleteAdminPatternTimeframe(fetchWithAuth, timeframe.id);
    } catch (err) {
      if (!mounted) return;
      setTimeframes(previous);
      setActionError(err instanceof Error ? err.message : "Failed to delete timeframe");
    } finally {
      if (mounted && deletingId() === timeframe.id) setDeletingId(null);
    }
  };

  const columns = createMemo<TableColumnDef<AdminPatternTimeframe>[]>(() => [
    {
      id: "order",
      header: () => cell("right", "#"),
      meta: { align: "right" },
      cell: ({ row }) => (
        <Box className={`flex justify-end ${MONO}`}>
          <Text size="xs" c="dimmed">
            {row.index + 1}
          </Text>
        </Box>
      ),
    },
    {
      id: "label",
      header: () => cell("left", "Timeframe"),
      accessorKey: "label",
      meta: { align: "left" },
      cell: ({ row }) => {
        const tf = row.original;
        return (
          <Box className="flex items-center justify-start">
            <Text size="xs" fw={700} data-testid={`admin-tf-label-${tf.id}`}>
              {tf.label}
            </Text>
          </Box>
        );
      },
    },
    {
      id: "duration",
      header: () => cell("right", "Duration"),
      accessorKey: "minutes",
      meta: { align: "right" },
      cell: ({ row }) => (
        <Box className={`flex justify-end ${MONO}`}>
          <Text size="xs">{formatDuration(row.original.minutes)}</Text>
        </Box>
      ),
    },
    {
      id: "native",
      header: () => cell("left", "Native"),
      accessorFn: (tf) => (tf.native ? "Yes" : `Resampled from ${tf.source_tf ?? "—"}`),
      meta: { align: "left" },
      cell: ({ row }) => {
        const tf = row.original;
        return (
          <Box className="flex items-center justify-start">
            <Text size="xs" c={tf.native ? "text.primary" : "dimmed"}>
              {tf.native ? "Yes" : `Resampled from ${tf.source_tf ?? "—"}`}
            </Text>
          </Box>
        );
      },
    },
    {
      id: "max_lookback_days",
      header: () => cell("right", "Max lookback"),
      accessorKey: "max_lookback_days",
      meta: { align: "right" },
      cell: ({ row }) => (
        <Box className={`flex justify-end ${MONO}`}>
          <Text size="xs">{row.original.max_lookback_days.toLocaleString()}</Text>
        </Box>
      ),
    },
    {
      id: "min_bars",
      header: () => cell("right", "Min bars"),
      accessorKey: "min_bars",
      meta: { align: "right" },
      cell: ({ row }) => (
        <Box className={`flex justify-end ${MONO}`}>
          <Text size="xs">{row.original.min_bars.toLocaleString()}</Text>
        </Box>
      ),
    },
    {
      id: "enabled",
      header: () => cell("center", "Enabled"),
      accessorKey: "enabled",
      meta: { align: "center" },
      cell: ({ row }) => {
        const tf = row.original;
        return (
          <Box className="flex justify-center">
            <Switch
              size="xs"
              aria-label={tf.label}
              checked={tf.enabled}
              disabled={mutationPending()}
              onChange={(checked) => void handleToggle(tf, checked)}
              data-testid={`admin-tf-toggle-${tf.id}`}
            />
          </Box>
        );
      },
    },
    {
      id: "move",
      header: () => cell("center", "Move"),
      meta: { align: "center" },
      cell: ({ row }) => {
        const tf = row.original;
        const index = row.index;
        return (
          <Box className="flex justify-center gap-1">
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label={`Move ${tf.id} up`}
              disabled={index === 0 || mutationPending()}
              onClick={() => void handleMove(index, -1)}
              data-testid={`admin-tf-up-${tf.id}`}
            >
              <Icon name="arrow-up" size={12} />
            </ActionIcon>
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label={`Move ${tf.id} down`}
              disabled={index === timeframes().length - 1 || mutationPending()}
              onClick={() => void handleMove(index, 1)}
              data-testid={`admin-tf-down-${tf.id}`}
            >
              <Icon name="arrow-down" size={12} />
            </ActionIcon>
          </Box>
        );
      },
    },
    {
      id: "delete",
      header: () => cell("center", ""),
      meta: { align: "center" },
      cell: ({ row }) => {
        const tf = row.original;
        if (!tf.custom) return null;
        return (
          <Box className="flex justify-center">
            <ActionIcon
              size="xs"
              variant="subtle"
              color="error"
              aria-label={`Delete ${tf.id}`}
              disabled={mutationPending()}
              onClick={() => void handleDelete(tf)}
              data-testid={`admin-tf-delete-${tf.id}`}
            >
              <Icon name="trash" size={12} />
            </ActionIcon>
          </Box>
        );
      },
    },
  ]);

  const enabledCount = () => timeframes().filter((tf) => tf.enabled).length;
  const totalCount = () => timeframes().length;
  const resampledCount = () => timeframes().filter((tf) => !tf.native).length;
  const totalsUnknown = () => !!loadError() && totalCount() === 0;
  const summary = () => totalsUnknown()
    ? "— enabled / — total · — resampled"
    : `${enabledCount()} enabled / ${totalCount()} total · ${resampledCount()} resampled`;

  return (
    <Show
      when={!loading() || timeframes().length > 0}
      fallback={
        <Box data-testid="admin-pattern-timeframes-panel" className="flex items-center gap-1 p-1">
          <Loader size="sm" />
          <Text size="xs" c="dimmed">
            Loading pattern timeframes…
          </Text>
        </Box>
      }
    >
      <Box
        data-testid="admin-pattern-timeframes-panel"
        className="flex h-full min-h-0 flex-col overflow-hidden p-[2px]"
      >
        <ToolbarRow gap={8} justify="space-between" wrap={false} className="shrink-0 px-1 py-[2px]">
          <Text size="xs" c="dimmed" data-testid="admin-tf-summary">
            {summary()}
          </Text>
          <Text size="xs" c="dimmed" data-testid="admin-tf-note">
            3m and 2h are off by default
          </Text>
        </ToolbarRow>

        <Show when={loadError()}>
          <Alert color="error" variant="light" data-testid="admin-tf-load-error">
            <ToolbarRow gap={8} justify="space-between">
              <Text size="xs">{loadError()}</Text>
              <Button
                size="xs"
                variant="light"
                onClick={() => void loadTimeframes()}
                data-testid="admin-tf-retry"
              >
                Retry
              </Button>
            </ToolbarRow>
          </Alert>
        </Show>

        <ToolbarRow gap={4} wrap className="shrink-0 px-1" data-testid="admin-tf-add-row">
          <NumberInput
            size="sm"
            className="shrink-0"
            w={120}
            min={1}
            placeholder="15"
            disabled={mutationPending() || !!loadError()}
            value={amount()}
            onChange={setAmount}
            data-testid="admin-tf-amount"
          />
          <Select
            size="sm"
            w={96}
            data={UNIT_DATA}
            value={unit()}
            disabled={mutationPending() || !!loadError()}
            onChange={(value) => setUnit(value ?? "m")}
            data-testid="admin-tf-unit"
          />
          <Show when={sourceOptions().length > 0}>
            <Text size="xs" c="dimmed">
              Source
            </Text>
            <Select
              size="sm"
              w={100}
              data={sourceOptions()}
              value={effectiveSource()}
              disabled={mutationPending() || !!loadError()}
              onChange={(value) => setSourceTf(value ?? SOURCE_AUTO)}
              data-testid="admin-tf-source"
            />
          </Show>
          <Button
            size="sm"
            variant="filled"
            disabled={!canAdd()}
            loading={adding()}
            onClick={() => void handleAdd()}
            data-testid="admin-tf-add"
          >
            Add
          </Button>
          <Text size="xs" c="dimmed">
            e.g. 45m, 6h, 2D, 3W, 3M
          </Text>
          <Show when={addError()}>
            <Text size="xs" c="error" data-testid="admin-tf-add-error">
              {addError()}
            </Text>
          </Show>
        </ToolbarRow>

        <Show when={actionError()}>
          <Alert color="error" variant="light" data-testid="admin-tf-error">
            {actionError()}
          </Alert>
        </Show>

        <Show when={!loadError() || timeframes().length > 0}>
          <Box
            className="flex min-h-0 flex-col"
            classList={{ "flex-1": timeframes().length > 0 }}
            data-testid="admin-tf-table-region"
          >
            <TanStackTable<AdminPatternTimeframe>
              data={timeframes()}
              columns={columns()}
              dataTestId="admin-pattern-timeframes"
              enableSorting={false}
              dense
              bare={timeframes().length === 0}
              fillContainer={timeframes().length > 0}
              minTableWidth={620}
              loading={loading()}
              loadingMessage="Loading pattern timeframes…"
              emptyMessage="No timeframes configured"
              getRowTestId={(tf) => `admin-tf-row-${tf.id}`}
            />
            <Text
              size="xs"
              c="dimmed"
              className="shrink-0 px-1 text-ui-micro sm:hidden"
              data-testid="admin-tf-scroll-hint"
            >
              Scroll →
            </Text>
          </Box>
        </Show>
      </Box>
    </Show>
  );
}
