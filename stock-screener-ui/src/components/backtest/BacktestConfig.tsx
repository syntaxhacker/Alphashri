import { createMemo, createEffect, For, Show, onCleanup, type JSX } from "solid-js";
import { Select, NumberInput, Checkbox, Button, Text, Box, Menu } from "@/ui";
import { IconPlayerPlay, IconChevronDown, IconRefresh } from "@/components/common/Icons";
import type { Strategy, StrategyVariation } from "../../types/backtest";
import { DEFAULT_DAYS } from "../../state/backtest";
import { BACKEND_STRATEGY_PARAM_SCHEMA } from "../../config/backtestDefaults";
import { ParamInput } from "./ParamInput";
import { SymbolChips } from "./SymbolChips";
interface BacktestConfigProps {
  strategies: Strategy[];
  variations: StrategyVariation[];
  selectedStrategy: string;
  selectedVariation: string | null;
  params: Record<string, any>;
  selectedSymbols: string[];
  days: number;
  includeCosts: boolean;
  isRunning: boolean;
  saveToHistory: boolean;
  onStrategyChange: (strategyId: string) => void;
  onVariationChange: (variationId: string | null) => void;
  onParamChange: (key: string, value: any) => void;
  onDaysChange: (days: number) => void;
  onIncludeCostsChange: (include: boolean) => void;
  onSaveToHistoryChange: (save: boolean) => void;
  onSymbolsChange: (symbols: string[]) => void;
  onReset: () => void;
  onRun: () => void;
  onRunAndSave: () => void;
}

function Field(props: { label?: string; span?: boolean; htmlFor?: string; children?: JSX.Element }) {
  const labelStyle = { "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 };
  return (
    <Box
      className="flex flex-col gap-1 min-w-0"
      style={{ "grid-column": props.span ? "1 / -1" : undefined }}
    >
      <Show when={props.label}>
        {props.htmlFor ? (
          <label htmlFor={props.htmlFor}>
            <Text size="xs" c="dimmed" fw={700} style={labelStyle}>
              {props.label}
            </Text>
          </label>
        ) : (
          <Text size="xs" c="dimmed" fw={700} style={labelStyle}>
            {props.label}
          </Text>
        )}
      </Show>
      {props.children}
    </Box>
  );
}

export function BacktestConfig(props: BacktestConfigProps) {
  const selectedVariationData = createMemo(() => props.variations.find((v) => v.id === props.selectedVariation));

  createEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (!props.isRunning && props.selectedSymbols.length > 0) {
          props.onRun();
        }
      }
    };
    document.addEventListener("keydown", handler);
    onCleanup(() => document.removeEventListener("keydown", handler));
  });

  // Only variations whose strategy the backtest engine can actually run. The bot
  // strategies list is broader (e.g. adx_trend), and selecting an unsupported one
  // previously produced a 200 with a null payload.
  const supportedIds = createMemo(() => new Set(props.strategies.map((s) => s.id.toLowerCase())));
  const runnableVariations = createMemo(() =>
    props.variations.filter((v) => supportedIds().has((v.strategy_type || "").toLowerCase())),
  );

  // Every backtestable strategy must be selectable — including ones with no saved
  // variation (e.g. `smc`). Those get a synthetic "run with defaults" option.
  const coveredStrategyIds = createMemo(
    () => new Set(runnableVariations().map((v) => (v.strategy_type || "").toLowerCase())),
  );
  const strategyOptions = createMemo(() =>
    props.strategies
      .filter((s) => !coveredStrategyIds().has(s.id.toLowerCase()))
      .map((s) => ({ value: `strategy:${s.id}`, label: `${s.name} (strategy)` })),
  );

  // The toolbar falls back to selectedStrategy when no variation is selected;
  // mirror that here so the picker shows the active strategy instead of the
  // placeholder when a variation covers it (or strategies have not loaded).
  const activeStrategyOption = createMemo(() => {
    if (props.selectedVariation || !props.selectedStrategy) return undefined;
    if (strategyOptions().some((o) => o.value === `strategy:${props.selectedStrategy}`)) return undefined;
    const active = props.strategies.find((s) => s.id.toLowerCase() === props.selectedStrategy.toLowerCase());
    return {
      value: `strategy:${props.selectedStrategy}`,
      label: active ? `${active.name} (strategy)` : props.selectedStrategy,
    };
  });

  const selectData = createMemo(() => {
    const activeOption = activeStrategyOption();
    return [
      ...runnableVariations()
        .filter((v) => v.is_template)
        .map((v) => ({ value: v.id, label: `${v.name} (${v.strategy_type})` })),
      ...runnableVariations()
        .filter((v) => !v.is_template)
        .map((v) => ({ value: v.id, label: v.name })),
      ...strategyOptions(),
      ...(activeOption ? [activeOption] : []),
      // Keep a label (instead of a raw UUID) if a persisted selection is no longer runnable.
      ...(props.selectedVariation && !runnableVariations().some((v) => v.id === props.selectedVariation)
        ? [{
            value: props.selectedVariation,
            label: `${selectedVariationData()?.name ?? selectedVariationData()?.strategy_type ?? "Selection"} (unsupported)`,
          }]
        : []),
    ];
  });

  const selectValue = createMemo(() =>
    props.selectedVariation
      ?? (props.selectedStrategy ? `strategy:${props.selectedStrategy}` : undefined),
  );

  const handleVariationChange = (value: string | null) => {
    if (value && value.startsWith("strategy:")) {
      props.onStrategyChange(value.slice("strategy:".length));
      return;
    }
    props.onVariationChange(value);
  };

  const handleRunAndSave = () => {
    props.onSaveToHistoryChange(true);
    props.onRunAndSave();
  };

  // Param widgets render from the generated backend schema for the selected
  // strategy (not the runtime fetchStrategies payload, which still drives
  // the strategy list above); a strategy absent from the schema — or with
  // an empty schema entry (week42) — renders no inputs.
  // The backend also overwrites params.include_costs unconditionally from
  // the top-level include_costs request field, so a per-param control
  // (ema_cross declares include_costs in get_params) would be a second,
  // misleading control. The top-level checkbox below is the sole control.
  const visibleParams = createMemo(() =>
    (BACKEND_STRATEGY_PARAM_SCHEMA[props.selectedStrategy] ?? []).filter(
      (param) => param.key !== "include_costs",
    ),
  );

  const hasParams = () => visibleParams().length > 0;

  // Distinguish "nothing selected yet" from "selected, but this strategy
  // declares no params" (empty schema, e.g. week42) in the fallback below.
  const emptyParamsText = createMemo(() =>
    props.selectedStrategy ? "No parameters for this strategy" : "Select a strategy to configure parameters",
  );

  return (
    <Box
      id="config-form"
      data-testid="strategy-config"
      className="p-4 grid grid-cols-2 gap-2 items-start"
    >
      <Field label="Strategy" span htmlFor="variation-select">
        <Select
          id="variation-select"
          className="config-variation-select"
          data-testid="variation-select"
          placeholder="Select strategy or template"
          value={selectValue()}
          onChange={(v) => handleVariationChange(v)}
          data={selectData()}
          size="sm"
          clearable
          searchable
          w="100%"
        />
        <Show when={selectedVariationData()?.description}>
          <Text size="xs" c="dimmed" style={{ "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis" }}>
            {selectedVariationData()?.description}
          </Text>
        </Show>
      </Field>

      <Field label="Symbols" span htmlFor="symbol-multiselect">
        <SymbolChips selectedSymbols={props.selectedSymbols} onSymbolsChange={props.onSymbolsChange} />
      </Field>

      <Show
        when={hasParams()}
        fallback={
          <Text size="xs" c="dimmed" style={{ "grid-column": "1 / -1" }}>
            {emptyParamsText()}
          </Text>
        }
      >
        <For each={visibleParams()}>{(param) => (
          <Field label={param.label}>
            {/* Boolean params render a bare 24px checkbox; centre it in the same
                30px control band as sibling number/select inputs so every param
                row measures the same height (label+gap+30). */}
            <Show
              when={param.type === "boolean"}
              fallback={
                <ParamInput
                  param={param}
                  value={props.params[param.key]}
                  onChange={(value) => props.onParamChange(param.key, value)}
                />
              }
            >
              <Box className="flex min-h-[30px] items-center" data-testid={`param-${param.key}-control`}>
                <ParamInput
                  param={param}
                  value={props.params[param.key]}
                  onChange={(value) => props.onParamChange(param.key, value)}
                />
              </Box>
            </Show>
          </Field>
        )}</For>
      </Show>

      <Field label="Days" htmlFor="backtest-days-input">
        <NumberInput
          id="backtest-days-input"
          data-testid="days-input"
          value={props.days}
          onChange={(v) => props.onDaysChange(Number(v) || DEFAULT_DAYS)}
          min={30}
          max={365}
          step={30}
          size="sm"
          w="100%"
        />
      </Field>

      <Field label="Options">
        <Box className="flex items-center min-h-[30px]">
          <Checkbox
            data-testid="include-costs-checkbox"
            label="Include Costs"
            checked={props.includeCosts}
            onChange={(checked) => props.onIncludeCostsChange(checked)}
            size="sm"
          />
        </Box>
      </Field>

      <Box
        className="col-span-2 flex min-w-0 max-w-full flex-wrap items-center justify-start gap-2 sm:max-w-none sm:justify-end"
      >
        <Button
          variant="filled"
          size="sm"
          className="w-full sm:w-auto"
          onClick={props.onRun}
          disabled={props.isRunning || props.selectedSymbols.length === 0}
          loading={props.isRunning}
          data-testid="run-backtest-btn"
          leftSection={props.isRunning ? undefined : <IconPlayerPlay size={12} />}
        >
          {props.isRunning ? "Running…" : "Run"}
        </Button>
        <Menu>
          <Menu.Target>
            <Button
              variant="filled"
              size="sm"
              disabled={props.isRunning || props.selectedSymbols.length === 0}
              aria-label="Open run options menu"
              data-testid="run-menu-btn"
              className="flex items-center justify-center w-[30px] px-0"
            >
              <IconChevronDown size={12} />
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              onClick={props.onRun}
              disabled={props.isRunning || props.selectedSymbols.length === 0}
              leftSection={<IconPlayerPlay size={14} />}
              data-testid="menu-run-backtest"
            >
              Run Backtest
            </Menu.Item>
            <Menu.Item
              onClick={handleRunAndSave}
              disabled={props.isRunning || props.selectedSymbols.length === 0}
              leftSection={<IconPlayerPlay size={14} />}
              data-testid="menu-run-save"
            >
              Run & Save to History
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              onClick={props.onReset}
              color="secondary"
              leftSection={<IconRefresh size={14} />}
              data-testid="reset-btn"
            >
              Reset Config
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Box>
    </Box>
  );
}
