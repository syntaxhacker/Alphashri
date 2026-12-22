import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
} from "solid-js";
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  NumberInput,
  Select,
  Skeleton,
  Stack,
  Switch,
  Text,
} from "@/ui";
import { ApiError } from "../../api/apiError";
import {
  INDEX_ALERT_DEFAULT_THRESHOLD_PCT,
  INDEX_ALERT_INDEXES,
  INDEX_ALERT_MAX_THRESHOLD_PCT,
  INDEX_ALERT_WINDOW_MIN,
  MAX_INDEX_ALERTS,
  fetchIndexAlerts,
  newIndexAlertId,
  saveIndexAlerts,
  type IndexAlert,
  type IndexAlertKind,
  type IndexAlertsResponse,
} from "../../api/notifier";

const INDEX_OPTIONS = [
  { value: "NIFTY", label: "NIFTY 50" },
  { value: "BANKNIFTY", label: "BANKNIFTY" },
];

const KIND_OPTIONS = [
  { value: "constituent_move", label: "Constituent move" },
  { value: "level", label: "Level cross" },
];

const LEVEL_DIRECTIONS = [
  { value: "any", label: "Any cross" },
  { value: "above", label: "Cross above" },
  { value: "below", label: "Cross below" },
];

const MOVE_DIRECTIONS = [
  { value: "any", label: "Any move" },
  { value: "up", label: "Up only" },
  { value: "down", label: "Down only" },
];

/** Transport seam for tests/storybook; the section defaults to the notifier client. */
export interface IndexAlertsClient {
  load: (signal?: AbortSignal) => Promise<IndexAlertsResponse>;
  save: (
    items: IndexAlert[],
    options?: { baseRevision?: string | null },
    signal?: AbortSignal,
  ) => Promise<IndexAlertsResponse>;
}

const DEFAULT_CLIENT: IndexAlertsClient = { load: fetchIndexAlerts, save: saveIndexAlerts };

export interface IndexAlertsSectionProps {
  client?: Partial<IndexAlertsClient>;
  /** Start expanded (tests / deep links); the drawer keeps it collapsed. */
  defaultOpen?: boolean;
}

export interface IndexAlertDraft {
  index: string;
  kind: IndexAlertKind;
  level: number | string;
  thresholdPct: number | string;
  direction: string;
}

function numericValue(value: number | string): number | null {
  if (value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatThreshold(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

function formatLevel(value: number): string {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export function indexAlertIndexLabel(index: string): string {
  return index === "BANKNIFTY" ? "BANKNIFTY" : "NIFTY 50";
}

/** One-line rule description shared by the list rows and tests. */
export function describeIndexAlert(item: IndexAlert): string {
  if (item.kind === "constituent_move") {
    const threshold = item.threshold_pct ?? INDEX_ALERT_DEFAULT_THRESHOLD_PCT;
    const window = item.window_min ?? INDEX_ALERT_WINDOW_MIN;
    const direction =
      item.direction === "up" ? "up " : item.direction === "down" ? "down " : "";
    return `any stock moves ${direction}≥ ${formatThreshold(threshold)}% in ${window} min`;
  }
  const level = item.level ?? 0;
  const direction =
    item.direction === "above"
      ? "crosses above"
      : item.direction === "below"
        ? "crosses below"
        : "crosses";
  return `${direction} ${formatLevel(level)}`;
}

export function validateIndexAlertDraft(
  draft: IndexAlertDraft,
  existing: readonly IndexAlert[] = [],
): string | null {
  if (!(INDEX_ALERT_INDEXES as readonly string[]).includes(draft.index)) {
    return "Pick an index.";
  }
  if (draft.kind === "level") {
    const level = numericValue(draft.level);
    if (level === null || level <= 0) return "Level must be a positive number.";
    if (!["any", "above", "below"].includes(draft.direction)) return "Pick a direction.";
    if (
      existing.some(
        (item) =>
          item.kind === "level" &&
          item.index === draft.index &&
          item.level === level &&
          item.direction === draft.direction,
      )
    ) {
      return "An identical level alert already exists.";
    }
    return null;
  }
  const threshold = numericValue(draft.thresholdPct);
  if (threshold === null || threshold <= 0) return "Threshold must be greater than 0%.";
  if (threshold > INDEX_ALERT_MAX_THRESHOLD_PCT) {
    return `Threshold must be at most ${INDEX_ALERT_MAX_THRESHOLD_PCT}%.`;
  }
  if (!["any", "up", "down"].includes(draft.direction)) return "Pick a direction.";
  if (
    existing.some(
      (item) =>
        item.kind === "constituent_move" &&
        item.index === draft.index &&
        item.direction === draft.direction &&
        item.threshold_pct === threshold &&
        (item.window_min ?? INDEX_ALERT_WINDOW_MIN) === INDEX_ALERT_WINDOW_MIN,
    )
  ) {
    return "An identical constituent-move alert already exists.";
  }
  return null;
}

export function indexAlertDraftToItem(
  draft: IndexAlertDraft,
  id: string = newIndexAlertId(),
): IndexAlert {
  if (draft.kind === "constituent_move") {
    return {
      id,
      index: draft.index,
      kind: "constituent_move",
      level: null,
      direction: draft.direction,
      enabled: true,
      cooldown_sec: null,
      threshold_pct: numericValue(draft.thresholdPct) ?? INDEX_ALERT_DEFAULT_THRESHOLD_PCT,
      window_min: INDEX_ALERT_WINDOW_MIN,
    };
  }
  return {
    id,
    index: draft.index,
    kind: "level",
    level: numericValue(draft.level),
    direction: draft.direction,
    enabled: true,
    cooldown_sec: null,
    threshold_pct: null,
    window_min: null,
  };
}

/** The backend answers a stale-revision write with 409 `index_alerts_conflict`. */
export function isIndexAlertConflict(error: unknown): boolean {
  if (error instanceof ApiError && error.status === 409) return true;
  const message = error instanceof Error ? error.message : "";
  return message.includes("index_alerts_conflict");
}

const INDEX_ALERT_ERROR_COPY: ReadonlyArray<readonly [string, string]> = [
  ["index_alerts_conflict", "These alerts changed elsewhere. Refresh and try again."],
  ["invalid_threshold", "Threshold must be above 0% and at most 50%."],
  ["unsupported_index", "Only NIFTY 50 and BANKNIFTY are supported."],
  ["unsupported_window", "Only the 5-minute window is supported."],
  ["invalid_level", "Level must be a positive number."],
  ["invalid_kind", "That alert type is not supported."],
  ["duplicate_alert", "An identical alert already exists."],
  ["too_many_alerts", `You can keep at most ${MAX_INDEX_ALERTS} index alerts.`],
  ["config_too_large", "The alert list is too large to save."],
  ["invalid_alert_params", "The alert was rejected. Check its values."],
];

export function indexAlertErrorText(
  error: unknown,
  fallback = "Something went wrong.",
): string {
  const code = error instanceof ApiError ? error.code : null;
  const message = error instanceof Error ? error.message : "";
  const haystack = `${code ?? ""} ${message}`;
  for (const [key, copy] of INDEX_ALERT_ERROR_COPY) {
    if (haystack.includes(key)) return copy;
  }
  return message.trim() || fallback;
}

/**
 * Per-user index alert rules (level crosses and constituent moves) with a
 * compact create form and an enable/delete list. Mounted in the notifications
 * preferences pane; the backend stores the whole list, so each toggle/delete
 * is a revision-guarded full-list save.
 */
export function IndexAlertsSection(props: IndexAlertsSectionProps) {
  const client = (): IndexAlertsClient => ({ ...DEFAULT_CLIENT, ...props.client });

  const [open, setOpen] = createSignal(props.defaultOpen ?? false);
  const [items, setItems] = createSignal<IndexAlert[]>([]);
  const [revision, setRevision] = createSignal<string | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [formError, setFormError] = createSignal<string | null>(null);

  const [formIndex, setFormIndex] = createSignal<string>("NIFTY");
  const [formKind, setFormKind] = createSignal<IndexAlertKind>("constituent_move");
  const [formLevel, setFormLevel] = createSignal<number | string>("");
  const [formThreshold, setFormThreshold] = createSignal<number | string>(
    INDEX_ALERT_DEFAULT_THRESHOLD_PCT,
  );
  const [formDirection, setFormDirection] = createSignal("any");

  let controller: AbortController | null = null;
  onCleanup(() => controller?.abort());

  const applyResponse = (response: IndexAlertsResponse) => {
    setItems(response.items);
    setRevision(response.revision ?? response.base_revision ?? null);
    setLoaded(true);
    setLoadError(null);
  };

  const reload = async (): Promise<void> => {
    controller?.abort();
    const request = new AbortController();
    controller = request;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await client().load(request.signal);
      if (request.signal.aborted || controller !== request) return;
      applyResponse(response);
    } catch (error) {
      if (request.signal.aborted || controller !== request) return;
      setLoadError(indexAlertErrorText(error, "Failed to load index alerts."));
    } finally {
      if (controller === request) {
        controller = null;
        setLoading(false);
      }
    }
  };

  createEffect(
    on(open, (isOpen) => {
      if (isOpen && !loaded() && !loading()) void reload();
    }),
  );

  const persist = async (next: IndexAlert[]): Promise<boolean> => {
    if (saving()) return false;
    setSaving(true);
    setSaveError(null);
    try {
      const response = await client().save(next, { baseRevision: revision() });
      applyResponse(response);
      return true;
    } catch (error) {
      if (isIndexAlertConflict(error)) {
        setSaveError("These alerts changed elsewhere. Refreshing the saved list.");
        await reload();
      } else {
        setSaveError(indexAlertErrorText(error, "Failed to save index alerts."));
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  const draft = (): IndexAlertDraft => ({
    index: formIndex(),
    kind: formKind(),
    level: formLevel(),
    thresholdPct: formThreshold(),
    direction: formDirection(),
  });

  const addAlert = async (): Promise<void> => {
    setFormError(null);
    if (items().length >= MAX_INDEX_ALERTS) {
      setFormError(`You can keep at most ${MAX_INDEX_ALERTS} index alerts.`);
      return;
    }
    const invalid = validateIndexAlertDraft(draft(), items());
    if (invalid !== null) {
      setFormError(invalid);
      return;
    }
    const saved = await persist([...items(), indexAlertDraftToItem(draft())]);
    if (saved) setFormLevel("");
  };

  const toggleAlert = (item: IndexAlert, enabled: boolean): void => {
    void persist(items().map((row) => (row.id === item.id ? { ...row, enabled } : row)));
  };

  const deleteAlert = (item: IndexAlert): void => {
    void persist(items().filter((row) => row.id !== item.id));
  };

  const directionOptions = () =>
    formKind() === "level" ? LEVEL_DIRECTIONS : MOVE_DIRECTIONS;

  const thresholdNumber = () => numericValue(formThreshold());

  const helpText = createMemo(() => {
    const indexLabel = indexAlertIndexLabel(formIndex());
    if (formKind() === "constituent_move") {
      const direction =
        formDirection() === "up" ? "up " : formDirection() === "down" ? "down " : "";
      const threshold = thresholdNumber() ?? INDEX_ALERT_DEFAULT_THRESHOLD_PCT;
      return `Notify when any ${indexLabel} stock moves ${direction}≥ ${formatThreshold(threshold)}% in ${INDEX_ALERT_WINDOW_MIN} minutes.`;
    }
    const level = numericValue(formLevel());
    const direction =
      formDirection() === "above" ? "above " : formDirection() === "below" ? "below " : "";
    return level === null
      ? `Notify when ${indexLabel} crosses ${direction}a level.`
      : `Notify when ${indexLabel} crosses ${direction}${formatLevel(level)}.`;
  });

  const tinyThreshold = createMemo(() => {
    if (formKind() !== "constituent_move") return false;
    const threshold = thresholdNumber();
    return threshold !== null && threshold < 0.1;
  });

  return (
    <section
      aria-label="Index alerts"
      data-testid="index-alerts-section"
      className="mt-2 border-t border-fin-border pt-2"
    >
      <button
        type="button"
        aria-expanded={open()}
        aria-controls="index-alerts-panel"
        onClick={() => setOpen((value) => !value)}
        data-testid="index-alerts-toggle"
        className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent p-0 text-left"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Text size="sm" fw={600}>
            Index alerts
          </Text>
          <Show when={loaded() && items().length > 0}>
            <Badge size="xs" variant="light" color="secondary">
              {items().length}
            </Badge>
          </Show>
        </span>
        <Text size="xs" c="secondary">
          {open() ? "Hide" : "Set up"}
        </Text>
      </button>

      <Show when={open()}>
        <Stack gap="xs" id="index-alerts-panel" className="pt-2">
          <Text size="xs" c="dimmed">
            NIFTY 50 / BANKNIFTY rules: a level cross, or a move in any index stock.
          </Text>

          <Show when={loading() && !loaded()}>
            <div data-testid="index-alerts-loading" aria-busy="true">
              <span className="sr-only">Loading index alerts…</span>
              <Stack gap="xs" aria-hidden="true">
                <Skeleton h={40} />
                <Skeleton h={40} />
              </Stack>
            </div>
          </Show>

          <Show when={loadError()}>
            {(message) => (
              <div
                role="alert"
                data-testid="index-alerts-error"
                className="flex items-center justify-between gap-2"
              >
                <Text size="xs" c="error">
                  {message()}
                </Text>
                <Button
                  variant="subtle"
                  size="xs"
                  onClick={() => void reload()}
                  data-testid="index-alerts-retry"
                >
                  Retry
                </Button>
              </div>
            )}
          </Show>

          <Show when={loaded()}>
            <Stack gap="xs">
              <Group gap="xs" align="flex-end">
                <Select
                  size="sm"
                  label="Index"
                  data={INDEX_OPTIONS}
                  value={formIndex()}
                  onChange={(value) => value && setFormIndex(value)}
                  w={132}
                  data-testid="index-alerts-index"
                />
                <Select
                  size="sm"
                  label="Alert type"
                  data={KIND_OPTIONS}
                  value={formKind()}
                  onChange={(value) => {
                    if (!value) return;
                    setFormKind(value as IndexAlertKind);
                    setFormDirection("any");
                  }}
                  w={168}
                  data-testid="index-alerts-kind"
                />
              </Group>

              <Show
                when={formKind() === "level"}
                fallback={
                  <Group gap="xs" align="flex-end">
                    <NumberInput
                      size="sm"
                      label="Threshold %"
                      value={formThreshold()}
                      onChange={setFormThreshold}
                      min={0.01}
                      max={INDEX_ALERT_MAX_THRESHOLD_PCT}
                      step={0.01}
                      decimalScale={2}
                      allowNegative={false}
                      suffix="%"
                      w={132}
                      data-testid="index-alerts-threshold"
                    />
                    <Text size="xs" c="secondary" className="pb-2">
                      over {INDEX_ALERT_WINDOW_MIN} min
                    </Text>
                  </Group>
                }
              >
                <NumberInput
                  size="sm"
                  label="Level"
                  value={formLevel()}
                  onChange={setFormLevel}
                  min={0}
                  step={50}
                  decimalScale={2}
                  allowNegative={false}
                  w={168}
                  data-testid="index-alerts-level"
                />
              </Show>

              <Select
                size="sm"
                label="Direction"
                data={directionOptions()}
                value={formDirection()}
                onChange={(value) => value && setFormDirection(value)}
                w={168}
                data-testid="index-alerts-direction"
              />

              <Text size="xs" c="secondary" data-testid="index-alerts-help">
                {helpText()}
              </Text>
              <Show when={tinyThreshold()}>
                <Text size="xs" c="warning" data-testid="index-alerts-tiny-warning">
                  Very noisy: {formatThreshold(thresholdNumber() ?? 0)}% can fire on a single
                  tick. 0.02% is the backend default but is rarely useful.
                </Text>
              </Show>

              <Group justify="flex-end" align="center" gap="xs">
                <Button
                  variant="filled"
                  size="xs"
                  onClick={() => void addAlert()}
                  disabled={saving() || items().length >= MAX_INDEX_ALERTS}
                  data-testid="index-alerts-add"
                >
                  Add alert
                </Button>
              </Group>
            </Stack>
          </Show>

          <Show when={formError()}>
            {(message) => (
              <div role="alert" data-testid="index-alerts-form-error">
                <Text size="xs" c="error">
                  {message()}
                </Text>
              </div>
            )}
          </Show>
          <Show when={saveError()}>
            {(message) => (
              <div role="alert" data-testid="index-alerts-save-error">
                <Text size="xs" c="error">
                  {message()}
                </Text>
              </div>
            )}
          </Show>

          <Show when={loaded() && items().length === 0}>
            <Text size="xs" c="dimmed" data-testid="index-alerts-empty">
              No index alerts yet.
            </Text>
          </Show>

          <Show when={items().length > 0}>
            <div data-testid="index-alerts-list" className="flex flex-col">
              <For each={items()}>
                {(item) => (
                  <div
                    data-testid={`index-alert-row-${item.id}`}
                    className="border-b border-fin-border py-1.5 last:border-b-0"
                  >
                    <Group justify="space-between" align="center" gap="xs" wrap="nowrap">
                      <div className="min-w-0">
                        <Group gap="xs" align="center">
                          <Text size="sm" fw={600} truncate className="min-w-0">
                            {indexAlertIndexLabel(item.index)}
                          </Text>
                          <Badge size="xs" variant="light" color="secondary">
                            {item.kind === "constituent_move" ? "Move" : "Level"}
                          </Badge>
                        </Group>
                        <Text
                          size="xs"
                          c="secondary"
                          truncate
                          title={describeIndexAlert(item)}
                          data-testid={`index-alert-description-${item.id}`}
                        >
                          {describeIndexAlert(item)}
                        </Text>
                      </div>
                      <Group gap="xs" align="center" className="shrink-0">
                        <Switch
                          size="xs"
                          checked={item.enabled}
                          onChange={(enabled) => toggleAlert(item, enabled)}
                          disabled={saving()}
                          aria-label={`Enable ${indexAlertIndexLabel(item.index)} alert`}
                          data-testid={`index-alert-enabled-${item.id}`}
                        />
                        <ActionIcon
                          variant="subtle"
                          size="xs"
                          aria-label="Delete index alert"
                          disabled={saving()}
                          onClick={() => deleteAlert(item)}
                          data-testid={`index-alert-delete-${item.id}`}
                        >
                          ✕
                        </ActionIcon>
                      </Group>
                    </Group>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Stack>
      </Show>
    </section>
  );
}
