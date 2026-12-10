import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
} from "solid-js";
import {
  Button,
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
  enabled: true;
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
  const [threshold, setThreshold] = createSignal<number | string>(seed.threshold);
  const [operator, setOperator] = createSignal<AlertRuleOperator>(seed.operator);
  const [cooldownSec, setCooldownSec] = createSignal(seed.cooldownSec);
  const [severity, setSeverity] = createSignal<AlertRuleSeverity>(seed.severity);
  const [telegram, setTelegram] = createSignal(seed.telegram);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);

  const isEdit = createMemo(() => props.initialRule != null);
  const isPctKind = createMemo(() => PCT_KINDS.has(kind()));
  const isSmaKind = createMemo(() => kind() === "sma20_daily_cross");
  const telegramAllowed = createMemo(() => isTelegramSeverity(severity()));

  // Reseed on every open so cancelling a previous edit never leaks its draft
  // into the next create/edit (drawer open-seed precedent).
  createEffect(
    on(
      () => props.opened,
      (opened, wasOpened) => {
        if (!opened || wasOpened === true) return;
        const next = seedFromRule(props.initialRule);
        setKind(next.kind);
        setThreshold(next.threshold);
        setOperator(next.operator);
        setCooldownSec(next.cooldownSec);
        setSeverity(next.severity);
        setTelegram(next.telegram);
        setSaveError(null);
        setSaving(false);
      },
    ),
  );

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
      enabled: true,
      cooldown_sec: cooldownSec(),
      severity: severity(),
      telegram: telegramAllowed() ? telegram() : false,
    };
    if (props.initialRule?.id) draft.id = props.initialRule.id;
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
