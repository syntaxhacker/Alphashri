import { createMemo, createEffect, createSignal, onMount, For, Show, onCleanup, type JSX } from "solid-js";
import { Select, NumberInput, Checkbox, Button, Text, Box, Menu } from "@/ui";
import { IconPlayerPlay, IconChevronDown, IconRefresh } from "@/components/common/Icons";
import type { Strategy, StrategyVariation } from "../../types/backtest";
import { DEFAULT_DAYS, MAX_BACKTEST_DAYS } from "../../state/backtest";
import { BACKEND_STRATEGY_PARAM_SCHEMA } from "../../config/backtestDefaults";
import { patternStrategyToParams } from "../../config/patternStrategy";
import type { SavedPatternStrategy } from "../../types/patternStrategy";
import * as palette from "@/ui/palette";
import { ParamInput } from "./ParamInput";
import { SymbolChips } from "./SymbolChips";
import { PatternStrategyConfigPanel } from "./PatternStrategyConfigPanel";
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
  /** Atomic apply of a saved pattern combo (set strategy + combo params). */
  onApplyPatternStrategy?: (strategy: SavedPatternStrategy) => void;
}

const FIELD_LABEL_STYLE = { "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 };

function Field(props: { label?: string; span?: boolean; htmlFor?: string; inline?: boolean; className?: string; title?: string; children?: JSX.Element }) {
  const labelNode = () =>
    props.label ? (
      props.htmlFor ? (
        <label htmlFor={props.htmlFor}>
          <Text size="xs" c="dimmed" fw={700} style={FIELD_LABEL_STYLE}>
            {props.label}
          </Text>
        </label>
      ) : (
        <Text size="xs" c="dimmed" fw={700} style={FIELD_LABEL_STYLE}>
          {props.label}
        </Text>
      )
    ) : undefined;
  // Inline variant: label sits left of the control in a fixed column so a
  // pinned section costs one 30px control row instead of label+control.
  // One structure whose classes key off `props.inline` inside JSX (reactive),
  // rather than an if-branch on a prop read once at mount.
  return (
    <Box
      // The grid variant stretches to its row and pins the control to the
      // bottom, so a wrapped 2-line label cannot push its own input below the
      // sibling column's input (measured 14px offset at the 320px rail).
      className={`${props.inline ? "flex min-w-0 items-center gap-2" : "flex h-full min-w-0 flex-col justify-between gap-1"}${props.className ? ` ${props.className}` : ""}`}
      style={{ "grid-column": props.span ? "1 / -1" : undefined }}
      title={props.title}
    >
      <Box className={props.inline ? "w-[72px] shrink-0" : undefined}>{labelNode()}</Box>
      <Box className={props.inline ? "flex min-w-0 flex-1 flex-col gap-1" : "contents"}>{props.children}</Box>
    </Box>
  );
}

export function BacktestConfig(props: BacktestConfigProps) {
  const selectedVariationData = createMemo(() => props.variations.find((v) => v.id === props.selectedVariation));
  const selectedDescription = createMemo(() => {
    const variationDescription = selectedVariationData()?.description;
    if (variationDescription) return variationDescription;
    const active = props.strategies.find(
      (s) => s.id.toLowerCase() === (props.selectedStrategy || "").toLowerCase(),
    );
    return active?.description || "";
  });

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

  // The Select input clips its value at narrow rail widths (no text-overflow
  // of its own), so the field carries the full label as a hover title.
  const selectLabel = createMemo(() => {
    const value = selectValue();
    if (!value) return "";
    return selectData().find((option) => option.value === value)?.label ?? value;
  });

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

  const isPatternTrade = createMemo(
    () => (props.selectedStrategy || "").toLowerCase() === "pattern_trade",
  );

  const handleApplyPatternStrategy = (strategy: SavedPatternStrategy) => {
    if (props.onApplyPatternStrategy) {
      props.onApplyPatternStrategy(strategy);
      return;
    }
    // Standalone/test callers without the atomic action still work.
    props.onStrategyChange("pattern_trade");
    for (const [key, value] of Object.entries(patternStrategyToParams(strategy))) {
      props.onParamChange(key, value);
    }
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

  // The params middle is the only scrolling region now (CollapsiblePanel's
  // body gets a full-height, non-overflowing child), so it carries the
  // scroll-region attrs — conditionally, mirroring CollapsiblePanel: a
  // keyboard-focusable labelled region only while it actually overflows.
  let paramsEl: HTMLDivElement | undefined;
  let paramsObserver: ResizeObserver | null = null;
  let paramsMutationObserver: MutationObserver | null = null;
  const [paramsOverflowing, setParamsOverflowing] = createSignal(false);
  const [paramsAtBottom, setParamsAtBottom] = createSignal(true);
  const measureParams = () => {
    const el = paramsEl;
    setParamsOverflowing(
      !!el && (el.scrollHeight - el.clientHeight > 2 || el.scrollWidth - el.clientWidth > 2),
    );
    setParamsAtBottom(!el || el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
  };
  const onParamsScroll = () => {
    const el = paramsEl;
    if (el) setParamsAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
  };
  const observeParams = (el: HTMLDivElement | undefined) => {
    paramsObserver?.disconnect();
    paramsObserver = null;
    paramsMutationObserver?.disconnect();
    paramsMutationObserver = null;
    paramsEl = el;
    if (el && typeof ResizeObserver !== "undefined") {
      paramsObserver = new ResizeObserver(measureParams);
      paramsObserver.observe(el);
      if (el.firstElementChild) paramsObserver.observe(el.firstElementChild);
    }
    // The scrollport's box survives a strategy switch, so a ResizeObserver
    // alone would leave the fade/region state stale after the params change
    // (same reason CollapsiblePanel watches its body for mutations).
    if (el && typeof MutationObserver !== "undefined") {
      paramsMutationObserver = new MutationObserver(measureParams);
      paramsMutationObserver.observe(el, { childList: true, subtree: true, characterData: true });
    }
    measureParams();
  };
  onMount(() => {
    const onResize = () => measureParams();
    window.addEventListener("resize", onResize);
    onCleanup(() => {
      window.removeEventListener("resize", onResize);
      paramsObserver?.disconnect();
      paramsMutationObserver?.disconnect();
    });
  });

  // Squeezed bands: when post-run panels shrink Config's body (measured
  // 161px at 1600×1000, 101px at 1280×720, 177px at 720p verifier probe),
  // the normal pinned chrome (85px top + 47px footer = 132px) leaves the
  // params viewport too short for even one full param row (49px) plus the
  // Parameters heading. "tight" (≤190px body) drops band padding to py-0
  // (100px chrome), hides the heading + variation description, and frees
  // enough viewport that the first param row fits fully at rest down to
  // ~150px bodies. Controls stay full-width inline rows — side-by-side
  // columns at rail width crush the selects (tag wrap, truncation), which
  // measured worse than the padding saving.
  const [bandMode, setBandMode] = createSignal<"normal" | "tight">("normal");
  const squeezed = () => bandMode() !== "normal";
  const tight = () => bandMode() === "tight";
  let rootEl: HTMLDivElement | undefined;
  let rootObserver: ResizeObserver | null = null;
  const measureRoot = () => {
    // clientHeight 0 (collapsed / no layout) keeps the normal mode.
    const h = rootEl?.clientHeight ?? 0;
    if (h > 0) setBandMode(h <= 190 ? "tight" : "normal");
    measureParams();
  };
  const observeRoot = (el: HTMLDivElement | undefined) => {
    rootObserver?.disconnect();
    rootObserver = null;
    rootEl = el;
    if (el && typeof ResizeObserver !== "undefined") {
      rootObserver = new ResizeObserver(measureRoot);
      rootObserver.observe(el);
    }
    measureRoot();
  };
  onCleanup(() => rootObserver?.disconnect());

  // Pinned layout inside CollapsiblePanel's scrolling body: the root fills
  // the body height (h-full) as a flex column, so the body itself never
  // overflows (no Scroll cue over the footer) and only the params middle
  // scrolls. Top (Strategy+Symbols) and bottom (Days+Include costs+Run)
  // are shrink-0 bands that stay visible at any panel height; their
  // inline labels keep the pinned chrome to ~84px + ~47px, and the
  // squeezed mode below shrinks it further when the body is shorter.
  return (
    <Box
      ref={observeRoot}
      id="config-form"
      data-testid="strategy-config"
      className="flex h-full min-h-0 flex-col"
    >
      <Box
        data-testid="config-pinned-top"
        className={`flex shrink-0 flex-col gap-2 border-b border-fin-border bg-fin-surface px-2 ${
          tight() ? "" : "py-2"
        }`}
      >
      <Field label="Strategy" inline htmlFor="variation-select" title={selectLabel() || undefined}>
        <Select
          id="variation-select"
          className="config-variation-select [&_input]:text-ellipsis"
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
        <Show when={!squeezed() && selectedDescription()}>
          <Text
            size="xs"
            c="dimmed"
            title={selectedDescription()}
            style={{ "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis" }}
          >
            {selectedDescription()}
          </Text>
        </Show>
      </Field>

      <Field label="Symbols" inline htmlFor="symbol-multiselect">
        <SymbolChips selectedSymbols={props.selectedSymbols} onSymbolsChange={props.onSymbolsChange} />
      </Field>
      </Box>

      {/* Relative wrap hosts the bottom fade (CollapsiblePanel cue pattern):
          at any panel height the viewport edge can fall mid-row, so the
          partial row is faded intentionally instead of hard-clipped.
          Proximity snap (heading + param rows are snap targets) settles
          scrolled positions on row boundaries; the heading target keeps
          scrollTop 0 reachable. Fade hides at the bottom (nothing partial). */}
      <Box className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={observeParams}
        data-testid="config-params-scroll"
        className={`min-h-0 flex-1 snap-y snap-proximity overflow-auto px-2 ${tight() ? "" : "py-2"}`}
        role={paramsOverflowing() ? "region" : undefined}
        tabIndex={paramsOverflowing() ? 0 : undefined}
        aria-label={paramsOverflowing() ? "Backtest parameters — scroll for more" : undefined}
        onScroll={onParamsScroll}
      >
        <Show when={!tight()}>
          <Box className="snap-start">
            <Text size="xs" c="dimmed" fw={700} style={FIELD_LABEL_STYLE}>
              Parameters
            </Text>
          </Box>
        </Show>
      <Show
        when={!isPatternTrade()}
        fallback={
          <PatternStrategyConfigPanel
            params={props.params}
            onApplyPatternStrategy={handleApplyPatternStrategy}
            onRun={props.onRun}
          />
        }
      >
        <Show
          when={hasParams()}
          fallback={
            <Text size="xs" c="dimmed" className="mt-2 block">
              {emptyParamsText()}
            </Text>
          }
        >
          <Box className="mt-2 grid grid-cols-2 items-stretch gap-2">
          <For each={visibleParams()}>{(param) => (
            <Field label={param.label} className="snap-start">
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
          </Box>
        </Show>
      </Show>
      </div>
      <Show when={paramsOverflowing() && !paramsAtBottom()}>
        <div
          aria-hidden="true"
          data-testid="config-params-fade"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-6"
          style={{ background: `linear-gradient(to top, ${palette.NT_BG} 15%, transparent 100%)` }}
        />
      </Show>
      </Box>

      <Box
        data-testid="config-pinned-footer"
        className={`shrink-0 border-t border-fin-border bg-fin-surface px-2 ${
          tight() ? "" : "py-2"
        }`}
      >
        <Box className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2">
          <Box className="flex items-center gap-2">
            <label htmlFor="backtest-days-input">
              <Text size="xs" c="dimmed" fw={700} style={FIELD_LABEL_STYLE}>
                Days
              </Text>
            </label>
            <Box className="w-24 shrink-0">
              <NumberInput
                id="backtest-days-input"
                data-testid="days-input"
                value={props.days}
                onChange={(v) => props.onDaysChange(Number(v) || DEFAULT_DAYS)}
                min={30}
                max={MAX_BACKTEST_DAYS}
                step={30}
                size="sm"
                w="100%"
              />
            </Box>
          </Box>

          <Box className="flex items-center min-h-[30px]">
            <Checkbox
              data-testid="include-costs-checkbox"
              label="Include Costs"
              checked={props.includeCosts}
              onChange={(checked) => props.onIncludeCostsChange(checked)}
              size="sm"
            />
          </Box>

      <Box
        className="ml-auto flex min-w-0 items-center gap-2"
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
        {/* Opens upward: the trigger lives in the pinned bottom band, so a
            downward menu would spill over the panel below. */}
        <Menu position="top-end">
          <Menu.Target>
            <Button
              variant="light"
              size="sm"
              disabled={props.isRunning || props.selectedSymbols.length === 0}
              aria-label="Open run options menu"
              title="Run options"
              data-testid="run-menu-btn"
              className="flex items-center justify-center w-[30px] px-0"
            >
              <IconChevronDown size={16} stroke={2.5} />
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
      </Box>
    </Box>
  );
}
