import { createMemo, createEffect, For, Show, onCleanup, type JSX } from "solid-js";
import { Select, NumberInput, Checkbox, Button, Text, Box, typeSize } from "@/ui";
import { Menu } from "../paper-trading/localOverlays";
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

function Field(props: { label?: string; span?: boolean; children?: JSX.Element }) {
  return (
    <Box
      className="flex flex-col gap-0.25 min-w-0"
      style={{ "grid-column": props.span ? "1 / -1" : undefined, display: "flex", "flex-direction": "column", gap: "2px", "min-width": 0 }}
    >
      <Show when={props.label}>
        <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "font-size": `${typeSize("micro")}px`, "line-height": 1.2 }}>
          {props.label}
        </Text>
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

  const selectData = createMemo(() => [
    ...runnableVariations()
      .filter((v) => v.is_template)
      .map((v) => ({ value: v.id, label: `${v.name} (${v.strategy_type})` })),
    ...runnableVariations()
      .filter((v) => !v.is_template)
      .map((v) => ({ value: v.id, label: v.name })),
    ...strategyOptions(),
    // Keep a label (instead of a raw UUID) if a persisted selection is no longer runnable.
    ...(props.selectedVariation && !runnableVariations().some((v) => v.id === props.selectedVariation)
      ? [{
          value: props.selectedVariation,
          label: `${selectedVariationData()?.name ?? selectedVariationData()?.strategy_type ?? "Selection"} (unsupported)`,
        }]
      : []),
  ]);

  const selectValue = createMemo(() =>
    props.selectedVariation
      ?? (strategyOptions().some((o) => o.value === `strategy:${props.selectedStrategy}`)
        ? `strategy:${props.selectedStrategy}`
        : undefined),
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
      className="p-1.5 grid grid-cols-2 gap-1.5 items-start"
      style={{ padding: "6px", display: "grid", "grid-template-columns": "1fr 1fr", gap: "6px", "align-items": "start" }}
    >
      <Field label="Strategy" span>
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
          <Text size="xs" c="dimmed" style={{ "margin-top": "2px", "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis" }}>
            {selectedVariationData()?.description}
          </Text>
        </Show>
      </Field>

      <Field label="Symbols" span>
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
            <ParamInput
              param={param}
              value={props.params[param.key]}
              onChange={(value) => props.onParamChange(param.key, value)}
            />
          </Field>
        )}</For>
      </Show>

      <Field label="Days">
        <NumberInput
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
        <Box className="flex items-center" style={{ display: "flex", "align-items": "center", "min-height": "32px" }}>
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
        className="col-span-2 flex min-w-0 flex-wrap items-center justify-start gap-1.5 max-w-[calc(100vw-12px)] sm:max-w-none sm:justify-end"
        style={{ "grid-column": "1 / -1" }}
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
          {props.isRunning ? null : "Run"}
        </Button>
        <Menu>
          <Menu.Target>
            <Button
              variant="filled"
              size="sm"
              disabled={props.isRunning || props.selectedSymbols.length === 0}
              style={{ padding: 0, width: "28px" }}
              aria-label="Open run options menu"
              data-testid="run-menu-btn"
              className="flex items-center justify-center"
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
