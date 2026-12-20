import { createMemo, createEffect, createSignal, onMount, For, Show, onCleanup, type JSX } from "solid-js";
import {
  Select,
  NumberInput,
  Chip,
  Button,
  ActionIcon,
  Text,
  Box,
  Menu,
  Popover,
  PopoverTarget,
  PopoverDropdown,
} from "@/ui";
import { IconPlayerPlay, IconChevronDown, IconRefresh } from "@/components/common/Icons";
import type { Strategy, StrategyVariation } from "../../types/backtest";
import { DEFAULT_DAYS, MAX_BACKTEST_DAYS } from "../../state/backtest";
import { BACKEND_STRATEGY_PARAM_SCHEMA } from "../../config/backtestDefaults";
import { patternStrategyToParams } from "../../config/patternStrategy";
import type { SavedPatternStrategy } from "../../types/patternStrategy";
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

// The form keeps a 30-day floor (test-pinned); the URL decoder follows the
// API's wider 1..MAX bound. See useBacktestQueryParams.normalizeDays.
const MIN_CONFIG_DAYS = 30;

export interface ParamsRowRect {
  /** Row top in the scrollport's content coordinate space. */
  top: number;
  height: number;
}

/**
 * At rest at the top of the params scrollport, return the scrollTop that puts
 * the viewport's bottom edge on a row boundary (no half-faded row), or null to
 * leave it alone.
 *
 * Only safe when the shift does not push a row's top edge out of view: the
 * caller passes rows in content coordinates, so `rows[0].top` is the whole
 * allowance before the first row would be clipped. Sliver rows (less than that
 * allowance visible) are left as-is: they read as "more below", not disabled.
 */
export function paramsRestScrollTop(input: {
  viewportHeight: number;
  scrollTop: number;
  rows: ParamsRowRect[];
  /** Bottom of the "Parameters" heading in content coords; 0 when absent. */
  headingBottom: number;
}): number | null {
  const { viewportHeight, scrollTop, rows, headingBottom } = input;
  const first = rows[0];
  if (!first || viewportHeight <= 0 || first.height <= 1) return null;
  const bottom = scrollTop + viewportHeight;
  const cut = rows.find((row) => row.top < bottom - 1 && row.top + row.height > bottom + 1);
  if (!cut) return null;
  const desired = scrollTop + (cut.top + cut.height - bottom);
  // Finishing the row is only worth it if the shift keeps row 1 whole.
  if (desired > first.top) return null;
  const target = Math.max(desired, headingBottom);
  if (target > first.top || target <= scrollTop + 1) return null;
  return target;
}

/** Dense row: 24px control band, 96px label column, control fills the rest. */
function Field(props: { label?: string; htmlFor?: string; className?: string; title?: string; inert?: boolean; rowId?: string; children?: JSX.Element }) {
  const labelNode = () =>
    props.label ? (
      props.htmlFor ? (
        <label htmlFor={props.htmlFor} className="block min-w-0">
          <Text size="xs" c="dimmed" fw={600} className="block truncate">
            {props.label}
          </Text>
        </label>
      ) : (
        <Text size="xs" c="dimmed" fw={600} className="block truncate">
          {props.label}
        </Text>
      )
    ) : undefined;
  return (
    <Box
      className={`flex h-6 min-w-0 items-center gap-2${props.inert ? " opacity-50" : ""}${props.className ? ` ${props.className}` : ""}`}
      title={props.title}
      inert={props.inert || undefined}
      aria-disabled={props.inert || undefined}
      data-param-row={props.rowId}
    >
      <Box className="w-[96px] shrink-0">{labelNode()}</Box>
      <Box className="flex min-w-0 flex-1 items-center gap-1">{props.children}</Box>
    </Box>
  );
}

/** Short chips for boolean params: one 20px wrap row instead of full rows. */
function shortBooleanLabel(label: string, key: string): string {
  const text = `${label} ${key}`.toLowerCase();
  if (/short/.test(text)) return "Shorts";
  if (/trailing/.test(text)) return "Trailing";
  if (/filter/.test(text)) return "Filters";
  return label.replace(/^enable\s+/i, "").replace(/\s*\?$/, "");
}

const ADVANCED_PARAM_KEY = /^(trade_size|cooldown_bars|cooldown_days|max_hold|max_holding_days)$/;

export function BacktestConfig(props: BacktestConfigProps) {
  const selectedVariationData = createMemo(() => props.variations.find((v) => v.id === props.selectedVariation));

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
      .map((s) => ({ value: `strategy:${s.id}`, label: `${s.name} (defaults)` })),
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
      label: active ? `${active.name} (defaults)` : props.selectedStrategy,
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
            label: `${selectedVariationData()?.name ?? selectedVariationData()?.strategy_type ?? "Selection"} (unavailable)`,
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

  // The Save-to-history chip makes the primary Run honour the choice; clear
  // the one-shot flag after the saving run so the next Run is a plain run.
  const handlePrimaryRun = () => {
    if (props.saveToHistory) {
      props.onRunAndSave();
      props.onSaveToHistoryChange(false);
      return;
    }
    props.onRun();
  };

  // A disabled Run with no explanation reads as a dead control; name the one
  // precondition the user can fix.
  const runBlockedReason = () =>
    props.selectedSymbols.length === 0 ? "Select at least one symbol to run" : undefined;

  // Visible counterpart of the disabled Run's title: a reason that only lives
  // in a tooltip is invisible to touch and keyboard users.
  const runHint = () =>
    props.isRunning ? "Backtest running - settings are locked" : runBlockedReason();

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

  // Density grouping: booleans share one 20px chip row, SL/TP share one row,
  // and the rarely edited sizing/holding params live behind one Advanced
  // popover instead of each costing a row.
  const booleanParams = createMemo(() => visibleParams().filter((p) => p.type === "boolean"));
  const nonBooleanParams = createMemo(() => visibleParams().filter((p) => p.type !== "boolean"));
  const advancedParams = createMemo(() => nonBooleanParams().filter((p) => ADVANCED_PARAM_KEY.test(p.key)));
  const coreParams = createMemo(() => nonBooleanParams().filter((p) => !ADVANCED_PARAM_KEY.test(p.key)));
  const slParam = createMemo(() => coreParams().find((p) => /^(stop_loss_pct|sl_pct)$/.test(p.key)));
  const tpParam = createMemo(() => coreParams().find((p) => /^(take_profit_pct|tp_pct)$/.test(p.key)));
  const hasSlTp = () => Boolean(slParam() && tpParam());
  const gridParams = createMemo(() =>
    coreParams().filter((p) => p !== slParam() && p !== tpParam()),
  );

  // Distinguish "nothing selected yet" from "selected, but this strategy
  // declares no params" (empty schema, e.g. week42) in the fallback below.
  const emptyParamsText = createMemo(() =>
    props.selectedStrategy ? "No parameters for this strategy" : "Select a strategy to configure parameters",
  );

  // Out-of-range day counts stay visible while typed (no silent rewrite) and
  // are explained inline; only a valid whole number is committed to the store.
  const [daysDraft, setDaysDraft] = createSignal<string | null>(null);
  createEffect(() => {
    // An external change (URL hydration, reset, stepper) supersedes a draft.
    void props.days;
    setDaysDraft(null);
  });
  const daysError = createMemo(() => {
    const raw = daysDraft();
    if (raw == null) return undefined;
    const numeric = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(numeric)) return "Enter a number of days.";
    if (!Number.isInteger(numeric)) return "Use whole days.";
    if (numeric < MIN_CONFIG_DAYS) return `Minimum is ${MIN_CONFIG_DAYS} days.`;
    if (numeric > MAX_BACKTEST_DAYS) return `Maximum is ${MAX_BACKTEST_DAYS} days.`;
    return undefined;
  });
  const handleDaysChange = (value: number | string) => {
    const raw = String(value ?? "");
    // Empty keeps the documented default fallback (test-pinned).
    if (raw.trim() === "") {
      setDaysDraft(null);
      props.onDaysChange(DEFAULT_DAYS);
      return;
    }
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || !Number.isInteger(numeric) || numeric < MIN_CONFIG_DAYS || numeric > MAX_BACKTEST_DAYS) {
      setDaysDraft(raw);
      return;
    }
    setDaysDraft(null);
    props.onDaysChange(numeric);
  };

  // The params middle is the only scrolling region now (CollapsiblePanel's
  // body gets a full-height, non-overflowing child), so it carries the
  // scroll-region attrs — conditionally, mirroring CollapsiblePanel: a
  // keyboard-focusable labelled region only while it actually overflows.
  let paramsEl: HTMLDivElement | undefined;
  let paramsObserver: ResizeObserver | null = null;
  let paramsMutationObserver: MutationObserver | null = null;
  const [paramsOverflowing, setParamsOverflowing] = createSignal(false);

  // Row geometry in content coordinates, read from the live DOM. Null when no
  // rows are rendered; zero heights (happy-dom) are filtered by callers.
  const readParamsRows = (): ParamsRowRect[] | null => {
    const el = paramsEl;
    if (!el) return null;
    const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-param-row]"));
    if (rows.length === 0) return null;
    const base = el.getBoundingClientRect().top - el.scrollTop;
    return rows.map((row) => {
      const rect = row.getBoundingClientRect();
      return { top: rect.top - base, height: rect.height };
    });
  };
  // Rest at the top of the list: shift by at most one row so the bottom edge
  // lands on a row boundary. Done only near the top, never after the user
  // scrolled away.
  const alignParamsAtRest = () => {
    const el = paramsEl;
    if (!el || el.scrollTop > 10) return;
    const rows = readParamsRows();
    if (!rows) return;
    const target = paramsRestScrollTop({
      viewportHeight: el.clientHeight,
      scrollTop: el.scrollTop,
      rows,
      headingBottom: 0,
    });
    if (target != null) el.scrollTop = target;
  };
  const measureParams = () => {
    const el = paramsEl;
    setParamsOverflowing(
      !!el && (el.scrollHeight - el.clientHeight > 2 || el.scrollWidth - el.clientWidth > 2),
    );
    alignParamsAtRest();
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
  // tight mode below shrinks it further when the body is shorter.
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
      <Field label="Strategy" htmlFor="variation-select" title={selectLabel() || undefined}>
        <Select
          id="variation-select"
          className="config-variation-select [&_input]:text-ellipsis"
          data-testid="variation-select"
          placeholder="Select strategy or template"
          value={selectValue()}
          onChange={(v) => handleVariationChange(v)}
          data={selectData()}
          size="xs"
          clearable
          searchable
          disabled={props.isRunning}
          w="100%"
        />
      </Field>

      <Field label="Symbols" htmlFor="symbol-multiselect" inert={props.isRunning}>
        <SymbolChips selectedSymbols={props.selectedSymbols} onSymbolsChange={props.onSymbolsChange} />
      </Field>
      </Box>

      {/* Params flow directly in the panel body: no heading or gradient cue,
          just the scrollport (kept keyboard-labelled only while it overflows).
          At rest it nudges the viewport onto a row boundary. */}
      <div
        ref={observeParams}
        data-testid="config-params-scroll"
        className={`@container min-h-0 flex-1 overflow-auto px-2 ${tight() ? "" : "py-1"}`}
        role={paramsOverflowing() ? "region" : undefined}
        tabIndex={paramsOverflowing() ? 0 : undefined}
        aria-label={paramsOverflowing() ? "Backtest parameters — scroll for more" : undefined}
      >
      <Show
        when={!isPatternTrade()}
        fallback={
          <Box
            inert={props.isRunning || undefined}
            aria-disabled={props.isRunning || undefined}
            className={props.isRunning ? "opacity-50" : undefined}
          >
            <PatternStrategyConfigPanel
              params={props.params}
              onApplyPatternStrategy={handleApplyPatternStrategy}
              onRun={props.onRun}
            />
          </Box>
        }
      >
        <Show
          when={hasParams()}
          fallback={
            <Text size="xs" c="dimmed" className="block py-1">
              {emptyParamsText()}
            </Text>
          }
        >
          {/* Booleans are one 20px wrap row, never full label+control rows. */}
          <Show when={booleanParams().length > 0}>
            <Box
              className="mb-1 flex flex-wrap items-center gap-1"
              inert={props.isRunning || undefined}
              aria-disabled={props.isRunning || undefined}
              data-testid="boolean-params-row"
            >
              <For each={booleanParams()}>{(param) => (
                <span data-param-row={param.key}>
                  <ParamInput
                    param={{ ...param, label: shortBooleanLabel(param.label, param.key) }}
                    value={props.params[param.key]}
                    onChange={(value) => props.onParamChange(param.key, value)}
                  />
                </span>
              )}</For>
            </Box>
          </Show>

          <Box
            className={`flex flex-col gap-1${props.isRunning ? " opacity-50" : ""}`}
            inert={props.isRunning || undefined}
            aria-disabled={props.isRunning || undefined}
          >
            {/* A paired SL/TP row reads as one decision and saves a row. */}
            <Show when={hasSlTp()}>
              <Box className="flex h-6 min-w-0 items-center gap-2">
                <Text size="xs" c="dimmed" fw={600} className="w-[96px] shrink-0 truncate">
                  SL / TP
                </Text>
                <span data-param-row={slParam()!.key}>
                  <ParamInput
                    param={slParam()!}
                    value={props.params[slParam()!.key]}
                    onChange={(value) => props.onParamChange(slParam()!.key, value)}
                    width={64}
                  />
                </span>
                <span data-param-row={tpParam()!.key}>
                  <ParamInput
                    param={tpParam()!}
                    value={props.params[tpParam()!.key]}
                    onChange={(value) => props.onParamChange(tpParam()!.key, value)}
                    width={64}
                  />
                </span>
              </Box>
            </Show>

            {/* One column below a 400px rail, two above it. */}
            <Box className="grid grid-cols-1 gap-1 @min-[400px]:grid-cols-2">
              <For each={gridParams()}>{(param) => (
                <Field label={param.label} rowId={param.key}>
                  <ParamInput
                    param={param}
                    value={props.params[param.key]}
                    onChange={(value) => props.onParamChange(param.key, value)}
                  />
                </Field>
              )}</For>
            </Box>

            <Show when={advancedParams().length > 0}>
              <Box className="flex h-6 items-center">
                <Popover position="top-start" width={280}>
                  <PopoverTarget>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="secondary"
                      rightSection={<IconChevronDown size={12} />}
                      data-testid="advanced-params-btn"
                    >
                      Advanced
                    </Button>
                  </PopoverTarget>
                  <PopoverDropdown p={2}>
                    <Box className="flex flex-col gap-1">
                      <For each={advancedParams()}>{(param) => (
                        <Field label={param.label}>
                          <ParamInput
                            param={param}
                            value={props.params[param.key]}
                            onChange={(value) => props.onParamChange(param.key, value)}
                          />
                        </Field>
                      )}</For>
                    </Box>
                  </PopoverDropdown>
                </Popover>
              </Box>
            </Show>
          </Box>
        </Show>
      </Show>
      </div>

      <Box
        data-testid="config-pinned-footer"
        className="shrink-0 border-t border-fin-border bg-fin-surface px-2 py-1"
      >
        <Box className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1">
          <Box className="flex h-7 items-center gap-1">
            <label htmlFor="backtest-days-input">
              <Text size="xs" c="dimmed" fw={600}>
                Days
              </Text>
            </label>
            <NumberInput
              id="backtest-days-input"
              data-testid="days-input"
              value={daysDraft() ?? props.days}
              onChange={handleDaysChange}
              error={daysError()}
              min={MIN_CONFIG_DAYS}
              max={MAX_BACKTEST_DAYS}
              step={30}
              suffix="d"
              hideControls
              size="xs"
              disabled={props.isRunning}
              w={64}
            />
          </Box>

          <Chip
            data-testid="include-costs-checkbox"
            checked={props.includeCosts}
            onChange={(checked) => props.onIncludeCostsChange(checked)}
            disabled={props.isRunning}
            size="xs"
          >
            Costs
          </Chip>

          <Box className="ml-auto flex min-w-0 items-center gap-1">
            <Show when={runHint()}>
              <Text
                size="xs"
                c="dimmed"
                className="max-w-[120px] truncate"
                data-testid="config-run-hint"
              >
                {runHint()}
              </Text>
            </Show>
            <Box className="inline-flex items-center">
              <Button
                variant="filled"
                size="xs"
                style={{ height: "28px" }}
                onClick={handlePrimaryRun}
                disabled={props.isRunning || props.selectedSymbols.length === 0}
                loading={props.isRunning}
                title={props.isRunning ? undefined : runBlockedReason()}
                aria-label="Run backtest"
                aria-keyshortcuts="Control+Enter Meta+Enter"
                data-testid="run-backtest-btn"
                leftSection={props.isRunning ? undefined : <IconPlayerPlay size={12} />}
              >
                {props.isRunning ? "Running…" : "Run"}
              </Button>
              {/* Opens upward: the trigger lives in the pinned bottom band, so
                  a downward menu would spill over the panel below. */}
              <Menu position="top-end">
                <Menu.Target>
                  {/* Menu.Target enriches a focusable descendant; the span
                      keeps it from adding a second, unnamed <button>. */}
                  <span className="inline-flex">
                    <ActionIcon
                      variant="light"
                      size="xs"
                      style={{ height: "28px", width: "28px" }}
                      disabled={props.isRunning || props.selectedSymbols.length === 0}
                      aria-label="Run options"
                      title={props.isRunning ? undefined : runBlockedReason() ?? "Run options"}
                      data-testid="run-menu-btn"
                    >
                      <IconChevronDown size={14} stroke={2.5} />
                    </ActionIcon>
                  </span>
                </Menu.Target>
                <Menu.Dropdown>
                  <Box className="px-2 py-1">
                    <Chip
                      size="xs"
                      checked={props.saveToHistory}
                      onChange={props.onSaveToHistoryChange}
                      data-testid="save-history-chip"
                    >
                      Save to history
                    </Chip>
                  </Box>
                  <Menu.Divider />
                  <Menu.Item
                    onClick={handleRunAndSave}
                    disabled={props.isRunning || props.selectedSymbols.length === 0}
                    leftSection={<IconPlayerPlay size={14} />}
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                    data-testid="menu-run-save"
                  >
                    Run & save
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Box>
            <ActionIcon
              variant="subtle"
              color="secondary"
              size="xs"
              onClick={props.onReset}
              disabled={props.isRunning}
              aria-label="Clear configuration"
              title="Clear configuration"
              data-testid="reset-btn"
            >
              <IconRefresh size={14} />
            </ActionIcon>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
