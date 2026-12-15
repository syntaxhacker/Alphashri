import { Select, NumberInput, Checkbox } from "@/ui";
import type { StrategyParam } from "../../types/backtest";
import type { BackendStrategyParam } from "../../config/backtestDefaults";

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
        data={(props.param.options ?? []).map((opt) => ({ value: opt, label: opt }))}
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
