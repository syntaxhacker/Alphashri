import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
} from "solid-js";
import {
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@/ui";

/**
 * Alert rule kinds owned by this dialog (W9 lane contract). The integrator
 * reconciles these with the W6 API types (`sma20_daily_cross` maps to the
 * backend SMA kind with `timeframe: "1D"`, `period: 20`).
 */
export type AlertRuleKind =
  | "price_above"
  | "price_below"
  | "price_crosses"
  | "pct_move_1m"
  | "pct_move_5m"
  | "pct_move_day"
  | "sma20_daily_cross";

export type AlertRuleSeverity = "info" | "warning" | "high" | "critical";

/** Direction carried in `operator` for `sma20_daily_cross` rules only. */
export type AlertRuleOperator = "crosses_above" | "crosses_below";

export interface AlertRuleDraft {
  id?: string;
  kind: AlertRuleKind;
  enabled: boolean;
  /** Price (market currency) for `price_*` kinds, percent for `pct_move_*` kinds. */
  threshold?: number;
  /** Only for `sma20_daily_cross`. */
  operator?: AlertRuleOperator;
  /** Only for `sma20_daily_cross` (`"1D"`). */
  timeframe?: string;
  /** Only for `sma20_daily_cross`, fixed at 20. */
  period?: 20;
  cooldown_sec: number;
  severity: AlertRuleSeverity;
  telegram: boolean;
}

/**
 * One stored rule as offered for management inside the dialog. `draft` is the
 * dialog-representable seed; `null` (with `excludedFromEdit`) means the rule
 * can be listed and deleted but must not be seeded into the form.
 */
export interface AlertRuleDialogExistingRule {
  id: string;
  label: string;
  draft?: AlertRuleDraft | null;
  excludedFromEdit?: boolean;
  excludedReason?: string | null;
}

export interface AlertRuleDialogProps {
  opened: boolean;
  onClose: () => void;
  symbol: string;
  market: string;
  initialRule?: AlertRuleDraft | null;
  /**
   * Resolving closes the dialog; rejecting keeps it open with the error.
   * The panel resolves at optimistic apply, so a later PUT failure
   * surfaces via its banner after rollback, not here.
   */
  onSave: (rule: AlertRuleDraft) => void | Promise<void>;
  /**
   * Stored rules for this symbol, listed above the form so per-rule edit,
   * per-rule delete and clear-all live in the dialog (not the table cell).
   * Absent/empty hides the list; hosts then keep the create/edit form only.
   */
  existingRules?: AlertRuleDialogExistingRule[];
  /** Rejecting keeps the list open with the error shown in the dialog. */
  onDeleteRule?: (ruleId: string) => void | Promise<void>;
  /** Rejecting keeps the list open with the error shown in the dialog. */
  onClearAllRules?: () => void | Promise<void>;
}

const KIND_OPTIONS: Array<{ value: AlertRuleKind; label: string }> = [
  { value: "price_above", label: "Price above" },
  { value: "price_below", label: "Price below" },
  { value: "price_crosses", label: "Price crosses" },
  { value: "pct_move_1m", label: "Move in 1m %" },
  { value: "pct_move_5m", label: "Move in 5m %" },
  { value: "pct_move_day", label: "Move in day %" },
  { value: "sma20_daily_cross", label: "SMA20 daily cross" },
];

const KIND_VALUES: readonly AlertRuleKind[] = KIND_OPTIONS.map((o) => o.value);

const SEVERITY_OPTIONS: Array<{ value: AlertRuleSeverity; label: string }> = [
  { value: "info", label: "Info" },
  { value: "warning", label: "Warning" },
  { value: "high", label: "High" },
  { value: "critical", label: "Critical" },
];

const SEVERITY_VALUES: readonly AlertRuleSeverity[] = SEVERITY_OPTIONS.map((o) => o.value);

/** Cooldown presets offered by the dialog; the draft carries seconds. */
const COOLDOWN_PRESETS: Array<{ value: string; label: string; seconds: number }> = [
  { value: "300", label: "5m", seconds: 300 },
  { value: "1800", label: "30m", seconds: 1800 },
  { value: "3600", label: "1h", seconds: 3600 },
  { value: "14400", label: "4h", seconds: 14400 },
];

const DEFAULT_COOLDOWN_SEC = 300;
const DEFAULT_SEVERITY: AlertRuleSeverity = "warning";

const PCT_KINDS: ReadonlySet<AlertRuleKind> = new Set(["pct_move_1m", "pct_move_5m", "pct_move_day"]);

function isTelegramSeverity(severity: AlertRuleSeverity): boolean {
  return severity === "high" || severity === "critical";
}

interface DialogSeed {
  kind: AlertRuleKind;
  enabled: boolean;
  threshold: number | string;
  operator: AlertRuleOperator;
  cooldownSec: number;
  severity: AlertRuleSeverity;
  telegram: boolean;
}

function seedFromRule(rule: AlertRuleDraft | null | undefined): DialogSeed {
  if (!rule) {
    return {
      kind: "price_above",
      enabled: true,
      threshold: "",
      operator: "crosses_above",
      cooldownSec: DEFAULT_COOLDOWN_SEC,
      severity: DEFAULT_SEVERITY,
      telegram: false,
    };
  }
  const severity = (SEVERITY_VALUES as readonly string[]).includes(rule.severity)
    ? rule.severity
    : DEFAULT_SEVERITY;
  return {
    kind: (KIND_VALUES as readonly string[]).includes(rule.kind) ? rule.kind : "price_above",
    enabled: rule.enabled !== false,
    threshold: rule.threshold ?? "",
    operator: rule.operator === "crosses_below" ? "crosses_below" : "crosses_above",
    cooldownSec:
      typeof rule.cooldown_sec === "number" &&
      Number.isFinite(rule.cooldown_sec) &&
      rule.cooldown_sec > 0
        ? rule.cooldown_sec
        : DEFAULT_COOLDOWN_SEC,
    severity,
    // Telegram is only offered at a high/critical floor (drawer precedent),
    // so a seeded below-floor opt-in can never ride along silently.
    telegram: rule.telegram && isTelegramSeverity(severity),
  };
}

export function AlertRuleDialog(props: AlertRuleDialogProps) {
  const seed = seedFromRule(props.initialRule);
  const [kind, setKind] = createSignal<AlertRuleKind>(seed.kind);
  const [enabled, setEnabled] = createSignal(seed.enabled);
  const [threshold, setThreshold] = createSignal<number | string>(seed.threshold);
  const [operator, setOperator] = createSignal<AlertRuleOperator>(seed.operator);
  const [cooldownSec, setCooldownSec] = createSignal(seed.cooldownSec);
  const [severity, setSeverity] = createSignal<AlertRuleSeverity>(seed.severity);
  const [telegram, setTelegram] = createSignal(seed.telegram);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  // Rule selected from the existing-rules list (`null` = creating a new one).
  // Selecting it reseeds the form in place so the dialog stays open.
  const [editingRuleId, setEditingRuleId] = createSignal<string | null>(
    props.initialRule?.id ?? null,
  );
  const [confirmingDeleteRuleId, setConfirmingDeleteRuleId] = createSignal<string | null>(null);
  const [deletingRuleId, setDeletingRuleId] = createSignal<string | null>(null);
  const [confirmingClearAll, setConfirmingClearAll] = createSignal(false);
  const [clearingAll, setClearingAll] = createSignal(false);
  const [deleteError, setDeleteError] = createSignal<string | null>(null);

  const isEdit = createMemo(() => props.initialRule != null || editingRuleId() != null);
  const isPctKind = createMemo(() => PCT_KINDS.has(kind()));
  const isSmaKind = createMemo(() => kind() === "sma20_daily_cross");
  const telegramAllowed = createMemo(() => isTelegramSeverity(severity()));

  const applySeed = (next: DialogSeed, ruleId: string | null) => {
    setKind(next.kind);
    setEnabled(next.enabled);
    setThreshold(next.threshold);
    setOperator(next.operator);
    setCooldownSec(next.cooldownSec);
    setSeverity(next.severity);
    setTelegram(next.telegram);
    setEditingRuleId(ruleId);
    setSaveError(null);
  };

  // Reseed on every open so cancelling a previous edit never leaks its draft
  // into the next create/edit (drawer open-seed precedent).
  createEffect(
    on(
      () => props.opened,
      (opened, wasOpened) => {
        if (!opened || wasOpened === true) return;
        applySeed(seedFromRule(props.initialRule), props.initialRule?.id ?? null);
        setSaving(false);
        setConfirmingDeleteRuleId(null);
        setDeletingRuleId(null);
        setConfirmingClearAll(false);
        setClearingAll(false);
        setDeleteError(null);
      },
    ),
  );

  const manageBusy = createMemo(() => deletingRuleId() !== null || clearingAll());

  const handleEditExistingRule = (rule: AlertRuleDialogExistingRule) => {
    // Excluded rules are never seeded: coercing them would silently change
    // the stored rule's semantics on the next save.
    if (rule.excludedFromEdit || !rule.draft || manageBusy()) return;
    setConfirmingDeleteRuleId(null);
    setConfirmingClearAll(false);
    setDeleteError(null);
    applySeed(seedFromRule(rule.draft), rule.id);
  };

  const handleNewRule = () => {
    setConfirmingDeleteRuleId(null);
    setConfirmingClearAll(false);
    setDeleteError(null);
    applySeed(seedFromRule(null), null);
  };

  const handleDeleteExistingRule = async (ruleId: string) => {
    if (!props.onDeleteRule || manageBusy()) return;
    setDeletingRuleId(ruleId);
    setDeleteError(null);
    try {
      await props.onDeleteRule(ruleId);
      setConfirmingDeleteRuleId(null);
      // A deleted rule must not remain the form's edit target.
      if (editingRuleId() === ruleId) applySeed(seedFromRule(null), null);
    } catch (failure) {
      setDeleteError(
        failure instanceof Error && failure.message
          ? failure.message
          : "Could not delete the alert.",
      );
    } finally {
      setDeletingRuleId(null);
    }
  };

  const handleClearAllExistingRules = async () => {
    if (!props.onClearAllRules || manageBusy()) return;
    setClearingAll(true);
    setDeleteError(null);
    try {
      await props.onClearAllRules();
      setConfirmingClearAll(false);
      setConfirmingDeleteRuleId(null);
      if (editingRuleId() != null) applySeed(seedFromRule(null), null);
    } catch (failure) {
      setDeleteError(
        failure instanceof Error && failure.message
          ? failure.message
          : "Could not delete all alerts.",
      );
    } finally {
      setClearingAll(false);
    }
  };

  const pricePrefix = () =>
    props.market?.trim().toLowerCase() === "usa" ? "$" : "₹";

  const thresholdError = createMemo(() => {
    if (isSmaKind()) return undefined;
    const value = threshold();
    const message = isPctKind()
      ? "Enter a percentage between 0.1% and 50%."
      : `Enter a price above ${pricePrefix()}0.`;
    if (value === "") return message;
    const numeric = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(numeric)) return message;
    return isPctKind()
      ? numeric >= 0.1 && numeric <= 50
        ? undefined
        : message
      : numeric > 0
        ? undefined
        : message;
  });

  const isValid = createMemo(
    () =>
      thresholdError() === undefined &&
      (SEVERITY_VALUES as readonly string[]).includes(severity()) &&
      Number.isFinite(cooldownSec()) &&
      cooldownSec() > 0,
  );

  const cooldownOptions = createMemo(() => {
    const current = cooldownSec();
    const options = COOLDOWN_PRESETS.map(({ value, label }) => ({ value, label }));
    // Preserve an edited rule's non-preset cooldown instead of blanking it.
    if (!COOLDOWN_PRESETS.some((preset) => preset.seconds === current)) {
      options.unshift({ value: String(current), label: `${current}s` });
    }
    return options;
  });

  const buildDraft = (): AlertRuleDraft => {
    const draft: AlertRuleDraft = {
      kind: kind(),
      enabled: enabled(),
      cooldown_sec: cooldownSec(),
      severity: severity(),
      telegram: telegramAllowed() ? telegram() : false,
    };
    const editRuleId = editingRuleId() ?? props.initialRule?.id;
    if (editRuleId) draft.id = editRuleId;
    if (!isSmaKind()) draft.threshold = Number(threshold());
    if (isSmaKind()) {
      draft.operator = operator();
      draft.timeframe = "1D";
      draft.period = 20;
    }
    return draft;
  };

  const handleSave = async () => {
    if (!isValid() || saving()) return;
    setSaving(true);
    setSaveError(null);
    try {
      await props.onSave(buildDraft());
      props.onClose();
    } catch (failure) {
      setSaveError(
        failure instanceof Error && failure.message
          ? failure.message
          : "Could not save this alert. Try again.",
      );
    } finally {
      setSaving(false);
    }
  };

  const clearSaveError = () => setSaveError(null);

  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title={`${isEdit() ? "Edit" : "New"} alert — ${props.symbol}`}
      size="md"
      data-testid="alert-rule-dialog"
    >
      <Stack gap="sm" className="px-3 pb-3">
        <Text size="xs" c="dimmed">
          {props.symbol} · {props.market}
        </Text>

        <Show when={(props.existingRules?.length ?? 0) > 0}>
          <Stack gap="xs" data-testid="alert-rule-existing">
            <Group justify="space-between" align="center" gap="xs">
              <Text size="xs" fw={600}>
                Existing alerts
              </Text>
              <Show when={editingRuleId() != null}>
                <Button
                  size="xs"
                  variant="subtle"
                  disabled={manageBusy()}
                  data-testid="alert-rule-new"
                  onClick={() => handleNewRule()}
                >
                  New alert
                </Button>
              </Show>
            </Group>
            <For each={props.existingRules ?? []}>
              {(rule) => (
                <div
                  className="flex items-center justify-between gap-2"
                  data-testid={`alert-rule-existing-${rule.id}`}
                >
                  <Text
                    size="xs"
                    className="min-w-0 flex-1"
                    title={rule.excludedReason ?? undefined}
                  >
                    {rule.label}
                  </Text>
                  <Show
                    when={confirmingDeleteRuleId() === rule.id}
                    fallback={
                      <>
                        <Button
                          size="xs"
                          variant="subtle"
                          disabled={
                            rule.excludedFromEdit ||
                            !rule.draft ||
                            editingRuleId() === rule.id ||
                            manageBusy()
                          }
                          title={
                            rule.excludedReason ??
                            (editingRuleId() === rule.id ? "Editing this alert below" : undefined)
                          }
                          aria-label={`Edit alert for ${props.symbol}: ${rule.label}`}
                          data-testid={`alert-rule-edit-${rule.id}`}
                          onClick={() => handleEditExistingRule(rule)}
                        >
                          Edit
                        </Button>
                        <Button
                          size="xs"
                          variant="subtle"
                          color="error"
                          disabled={manageBusy()}
                          aria-label={`Delete alert for ${props.symbol}: ${rule.label}`}
                          data-testid={`alert-rule-delete-${rule.id}`}
                          onClick={() => {
                            setConfirmingClearAll(false);
                            setDeleteError(null);
                            setConfirmingDeleteRuleId(rule.id);
                          }}
                        >
                          Delete
                        </Button>
                      </>
                    }
                  >
                    <Button
                      size="xs"
                      color="error"
                      disabled={deletingRuleId() === rule.id}
                      loading={deletingRuleId() === rule.id}
                      aria-label={`Confirm delete alert for ${props.symbol}: ${rule.label}`}
                      data-testid={`alert-rule-delete-confirm-${rule.id}`}
                      onClick={() => void handleDeleteExistingRule(rule.id)}
                    >
                      Delete?
                    </Button>
                    <Button
                      size="xs"
                      variant="subtle"
                      disabled={deletingRuleId() === rule.id}
                      aria-label={`Cancel delete alert for ${props.symbol}: ${rule.label}`}
                      data-testid={`alert-rule-delete-cancel-${rule.id}`}
                      onClick={() => setConfirmingDeleteRuleId(null)}
                    >
                      Cancel
                    </Button>
                  </Show>
                </div>
              )}
            </For>
            <Show when={(props.existingRules?.length ?? 0) > 1 && props.onClearAllRules}>
              <Show
                when={confirmingClearAll()}
                fallback={
                  <Button
                    size="xs"
                    variant="subtle"
                    color="error"
                    disabled={manageBusy()}
                    aria-label={`Clear all alerts for ${props.symbol}`}
                    data-testid={`alert-rule-clear-all-${props.symbol}`}
                    onClick={() => {
                      setConfirmingDeleteRuleId(null);
                      setDeleteError(null);
                      setConfirmingClearAll(true);
                    }}
                  >
                    Clear all alerts
                  </Button>
                }
              >
                <Group gap="xs">
                  <Button
                    size="xs"
                    color="error"
                    disabled={clearingAll()}
                    loading={clearingAll()}
                    aria-label={`Confirm clear all alerts for ${props.symbol}`}
                    data-testid={`alert-rule-clear-all-confirm-${props.symbol}`}
                    onClick={() => void handleClearAllExistingRules()}
                  >
                    Clear all?
                  </Button>
                  <Button
                    size="xs"
                    variant="subtle"
                    disabled={clearingAll()}
                    aria-label={`Cancel clear all alerts for ${props.symbol}`}
                    data-testid={`alert-rule-clear-all-cancel-${props.symbol}`}
                    onClick={() => setConfirmingClearAll(false)}
                  >
                    Cancel
                  </Button>
                </Group>
              </Show>
            </Show>
          </Stack>
        </Show>

        <Show when={deleteError()}>
          {(message) => (
            <div role="alert" data-testid="alert-rule-delete-error">
              <Text size="xs" c="error">
                {message()}
              </Text>
            </div>
          )}
        </Show>

        {/* Kit initial-focus opt-in: the Select does not forward
            `data-autofocus` to its native control, so the wrapper carries
            it and the Modal focus trap/restore stays the kit's job. */}
        <div data-autofocus tabIndex={-1}>
          <Select
            label="Condition"
            size="sm"
            required
            data={KIND_OPTIONS}
            value={kind()}
            onChange={(value) => {
              clearSaveError();
              if (value && (KIND_VALUES as readonly string[]).includes(value)) {
                setKind(value as AlertRuleKind);
                if (value === "pct_move_1m") setThreshold(0.5);
              }
            }}
            data-testid="alert-rule-kind"
          />
        </div>

        <Show
          when={isSmaKind()}
          fallback={
            <NumberInput
              label="Threshold"
              size="sm"
              required
              prefix={isPctKind() ? undefined : pricePrefix()}
              suffix={isPctKind() ? "%" : undefined}
              placeholder={isPctKind() ? "e.g. 3" : "e.g. 2500"}
              value={threshold()}
              min={0}
              step={0.01}
              allowNegative
              clampBehavior="none"
              error={thresholdError()}
              onChange={(value) => {
                clearSaveError();
                setThreshold(value);
              }}
              data-testid="alert-rule-threshold"
            />
          }
        >
          <Stack gap="sm">
            <Select
              label="Direction"
              size="sm"
              required
              data={[
                { value: "crosses_above", label: "Crosses above" },
                { value: "crosses_below", label: "Crosses below" },
              ]}
              value={operator()}
              onChange={(value) => {
                clearSaveError();
                if (value === "crosses_above" || value === "crosses_below") {
                  setOperator(value);
                }
              }}
              data-testid="alert-rule-direction"
            />
            <TextInput
              label="Period"
              size="sm"
              value="20"
              disabled
              description="In this dialog, SMA20 daily cross is fixed at period 20."
              data-testid="alert-rule-period"
            />
          </Stack>
        </Show>

        <Group align="center" gap="sm">
          <Select
            label="Cooldown"
            size="sm"
            w={160}
            data={cooldownOptions()}
            value={String(cooldownSec())}
            onChange={(value) => {
              clearSaveError();
              const seconds = value == null ? NaN : Number(value);
              if (Number.isFinite(seconds) && seconds > 0) setCooldownSec(seconds);
            }}
            data-testid="alert-rule-cooldown"
          />
          <Select
            label="Severity"
            size="sm"
            w={160}
            data={SEVERITY_OPTIONS}
            value={severity()}
            onChange={(value) => {
              clearSaveError();
              if (!value || !(SEVERITY_VALUES as readonly string[]).includes(value)) return;
              const next = value as AlertRuleSeverity;
              setSeverity(next);
              // Telegram is only offered at a high/critical floor (drawer
              // toast precedent), so dropping below the floor clears it.
              if (!isTelegramSeverity(next)) setTelegram(false);
            }}
            data-testid="alert-rule-severity"
          />
        </Group>

        <Checkbox
          label="Enabled"
          size="sm"
          checked={enabled()}
          onChange={(value) => {
            clearSaveError();
            setEnabled(value);
          }}
          data-testid="alert-rule-enabled"
        />

        <Switch
          label="Telegram"
          size="sm"
          checked={telegram()}
          disabled={!telegramAllowed()}
          description={
            telegramAllowed()
              ? undefined
              : "Telegram needs high or critical severity."
          }
          onChange={(value) => {
            clearSaveError();
            setTelegram(value);
          }}
          data-testid="alert-rule-telegram"
        />

        <Show when={saveError()}>
          {(message) => (
            <div role="alert" data-testid="alert-rule-save-error">
              <Text size="xs" c="error">
                {message()}
              </Text>
            </div>
          )}
        </Show>

        <Group justify="flex-end" align="center" gap="xs">
          <Button
            variant="subtle"
            size="sm"
            onClick={() => props.onClose()}
            data-testid="alert-rule-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="filled"
            size="sm"
            disabled={!isValid() || saving()}
            loading={saving()}
            onClick={() => void handleSave()}
            data-testid="alert-rule-save"
          >
            {isEdit() ? "Save changes" : "Create alert"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
