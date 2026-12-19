import { Select, NumberInput, Checkbox } from "@/ui";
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

export function paramOptionLabel(key: string, value: string): string {
  return PARAM_OPTION_LABELS[key]?.[value] ?? value;
}

export function ParamInput(props: {
  // Generated schema entries (type: string, nullable optionals) and runtime
  // StrategyParam specs share the same fields; accept both shapes.
  param: StrategyParam | BackendStrategyParam;
  value: any;
  onChange: (value: any) => void;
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
        size="sm"
        w="100%"
      />
    );
  }

  if (props.param.type === "boolean") {
    return (
      <Checkbox
        data-testid={testId()}
        aria-label={props.param.label}
        checked={props.value ?? props.param.default}
        onChange={(checked) => props.onChange(checked)}
        size="sm"
      />
    );
  }

  return (
    <NumberInput
      data-testid={testId()}
      aria-label={props.param.label}
      value={props.value ?? props.param.default}
      onChange={(v) => props.onChange(Number(v))}
      min={props.param.min ?? undefined}
      max={props.param.max ?? undefined}
      step={props.param.step ?? 1}
      size="sm"
      w="100%"
    />
  );
}
