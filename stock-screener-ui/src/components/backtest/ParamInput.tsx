import { Select, NumberInput, Chip } from "@/ui";
import type { StrategyParam } from "../../types/backtest";
import type { BackendStrategyParam } from "../../config/backtestDefaults";
import { PATTERN_LABELS } from "@/config/patternCatalog";

/** Friendly labels for backend select values whose wire tokens are slugs. */
const PARAM_OPTION_LABELS: Record<string, Record<string, string>> = {
  pattern_id: PATTERN_LABELS,
  side: { auto: "Auto (pattern direction)", long: "Long", short: "Short" },
  signal_status: {
    confirmed: "Confirmed breakout",
    forming: "Forming (pre-breakout)",
    any: "Any active (includes forming)",
  },
};

/**
 * Last-resort label for a wire token the catalog above has not named yet:
 * `some_strategy_slug` reads "Some Strategy Slug" instead of leaking the raw
 * token. Values that are already human (numbers, "5m") pass through unchanged.
 */
function humanizeOption(value: string): string {
  if (!/[_-]/.test(value)) return value;
  return value
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Timeframe values are minutes on the wire; never show a bare number. */
function timeframeOptionLabel(value: string): string {
  const token = value.trim();
  if (/^(1d|d|day|daily)$/i.test(token)) return "1D";
  if (/^\d+(\.\d+)?$/.test(token)) return `${token}m`;
  return token;
}

export function paramOptionLabel(key: string, value: string): string {
  if (key === "timeframe") return timeframeOptionLabel(value);
  return PARAM_OPTION_LABELS[key]?.[value] ?? humanizeOption(value);
}

/**
 * Unit suffix for a numeric field, derived from its label: a percent stays a
 * percent, a bar count reads "bars", a holding window reads "d", and so on.
 * Unknown labels get no suffix rather than a guessed one.
 */
export function paramUnit(label: string | undefined): string | undefined {
  if (!label) return undefined;
  const text = label.toLowerCase();
  if (label.includes("%") || /percent|pct/.test(text)) return "%";
  if (/r\s*:\s*r|risk\s*\/?\s*reward|reward|ratio/.test(text)) return "R:R";
  if (/\b(days?|d)\b/.test(text)) return "d";
  if (/\bbars?\b/.test(text)) return "bars";
  if (/\b(min|minutes?)\b/.test(text)) return "min";
  if (/\b(sec|seconds?)\b/.test(text)) return "s";
  if (/\b(size|qty|quantity)\b/.test(text)) return "qty";
  if (/\b(x|multiplier)\b/.test(text)) return "x";
  return undefined;
}

/** URL/DB payloads can carry "false"/"0" as text; bool() would read them as true. */
function parseBooleanParam(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const token = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(token)) return true;
    if (["false", "0", "no", "off"].includes(token)) return false;
  }
  return Boolean(value);
}

export function ParamInput(props: {
  // Generated schema entries (type: string, nullable optionals) and runtime
  // StrategyParam specs share the same fields; accept both shapes.
  param: StrategyParam | BackendStrategyParam;
  value: any;
  onChange: (value: any) => void;
  /** Dense rows pass a narrower field width (e.g. 64px for an SL/TP pair). */
  width?: number | string;
}) {
  const testId = () => `param-${props.param.key}`;

  if (props.param.type === "select") {
    return (
      <Select
        data-testid={testId()}
        aria-label={props.param.label}
        value={props.value ?? props.param.default}
        onChange={(v) => v && props.onChange(v)}
        data={(props.param.options ?? []).map((opt) => ({
          value: opt,
          label: paramOptionLabel(props.param.key, opt),
        }))}
        searchable={props.param.key === "pattern_id"}
        size="xs"
        w={props.width ?? 96}
      />
    );
  }

  if (props.param.type === "boolean") {
    return (
      <Chip
        data-testid={testId()}
        checked={parseBooleanParam(props.value ?? props.param.default)}
        onChange={(checked) => props.onChange(checked)}
        size="xs"
      >
        {props.param.label}
      </Chip>
    );
  }

  return (
    <NumberInput
      data-testid={testId()}
      aria-label={props.param.label}
      value={props.value ?? props.param.default}
      // Clearing a number field is "unset", not zero: never coerce "" to 0.
      onChange={(v) => {
        if (v === "" || v == null) return;
        const numeric = Number(v);
        if (!Number.isFinite(numeric)) return;
        props.onChange(numeric);
      }}
      min={props.param.min ?? undefined}
      max={props.param.max ?? undefined}
      step={props.param.step ?? 1}
      suffix={paramUnit(props.param.label)}
      hideControls
      size="xs"
      w={props.width ?? 72}
    />
  );
}
