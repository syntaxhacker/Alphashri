import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import {
  Alert,
  Badge,
  Box,
  Button,
  Modal,
  NumberInput,
  SegmentedControl,
  Select,
  Text,
  TextInput,
} from "@/ui";
import * as palette from "@/ui/palette";
import { PATTERN_FAMILIES } from "@/config/patternCatalog";
import {
  CURRENT_PATTERN_COMBO_ID,
  MAX_PATTERN_RR_TARGET,
  MAX_PATTERN_RULES,
  MIN_PATTERN_RR_TARGET,
  PATTERN_EXIT_MODE_OPTIONS,
  PATTERN_MATCH_MODE_OPTIONS,
  PATTERN_QUICK_PRESETS,
  PATTERN_RULE_STATUS_OPTIONS,
  PATTERN_SIDE_OPTIONS,
  PATTERN_TIMEFRAME_OPTIONS,
  clonePatternStrategy,
  createPatternStrategyId,
  defaultPatternRule,
  describePatternLibraryError,
  describePatternStrategy,
  formatPatternRr,
  newPatternStrategyDraft,
  normalizePatternRrTarget,
  patternDirection,
  patternDirectionLabel,
  patternExitModeOf,
  patternName,
  patternRrTargetOf,
  patternSideLabel,
  patternStrategiesMatchContent,
  patternStrategyErrors,
  patternTimeframeOf,
} from "@/config/patternStrategy";
import type { PatternQuickPreset } from "@/config/patternStrategy";
import {
  arePatternStrategiesLoading,
  deletePatternStrategy,
  getPatternStrategies,
  getPatternStrategiesError,
  isSavingPatternStrategies,
  loadPatternStrategies,
  savePatternStrategy,
} from "@/state/patternStrategies";
import type {
  PatternComboMode,
  PatternExitMode,
  PatternRuleStatus,
  PatternTimeframe,
  PatternTradeSide,
  SavedPatternStrategy,
} from "../../types/patternStrategy";
import { BACKEND_STRATEGY_PARAM_SCHEMA } from "../../config/backtestDefaults";

export interface PatternStrategyBuilderProps {
  opened: boolean;
  onClose: () => void;
  /** Current Backtest combo (or saved strategy) to seed the editor. */
  seedStrategy?: SavedPatternStrategy;
  onApply: (strategy: SavedPatternStrategy) => void;
  onRun?: (strategy: SavedPatternStrategy) => void;
}

const FIELD_LABEL =
  "text-ui-micro font-bold uppercase tracking-[0.5px] text-fin-text-muted";

/**
 * Backend-declared bounds for the pattern trade plan (pattern_trade get_params
 * → generated BACKEND_STRATEGY_PARAM_SCHEMA). The builder clamps to exactly
 * what the backend validates instead of restating the numbers here.
 */
const PATTERN_PLAN_PARAMS = new Map(
  (BACKEND_STRATEGY_PARAM_SCHEMA["pattern_trade"] ?? []).map((param) => [param.key, param]),
);

function patternParamBounds(key: string): { min?: number; max?: number } {
  const param = PATTERN_PLAN_PARAMS.get(key);
  return { min: param?.min ?? undefined, max: param?.max ?? undefined };
}

function clampPatternParam(key: string, value: number): number {
  const { min, max } = patternParamBounds(key);
  return Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, value));
}

function directionColor(direction: "bullish" | "bearish" | "neutral"): string {
  if (direction === "bullish") return palette.POSITIVE;
  if (direction === "bearish") return palette.NEGATIVE;
  return palette.TEXT_MUTED;
}

export function PatternStrategyBuilder(props: PatternStrategyBuilderProps) {
  const [draft, setDraft] = createSignal<SavedPatternStrategy>(newPatternStrategyDraft());
  const [localError, setLocalError] = createSignal<string | null>(null);
  let wasOpen = false;

  createEffect(() => {
    const opened = props.opened;
    if (!opened) {
      wasOpen = false;
      return;
    }
    if (wasOpen) return;
    wasOpen = true;
    void loadPatternStrategies();
    const seed = props.seedStrategy;
    setDraft(seed ? clonePatternStrategy(seed) : newPatternStrategyDraft());
    setLocalError(null);
  });

  /**
   * The saved strategy this draft represents, if any. An explicit id is
   * enough for a UUID-identified strategy, but the parser's fallback id
   * (`CURRENT_PATTERN_COMBO_ID`) is shared with the unsaved running combo, so
   * that one only matches when the content is actually the same.
   */
  const savedDraft = createMemo(() => {
    const current = draft();
    return getPatternStrategies().find(
      (strategy) =>
        strategy.id === current.id &&
        (current.id !== CURRENT_PATTERN_COMBO_ID ||
          patternStrategiesMatchContent(strategy, current)),
    );
  });
  const isSavedDraft = () => Boolean(savedDraft());
  const selectedSavedId = () => savedDraft()?.id ?? null;
  const libraryError = createMemo(() =>
    describePatternLibraryError(getPatternStrategiesError()),
  );
  const atRuleLimit = () => draft().patterns.length >= MAX_PATTERN_RULES;

  const validationErrors = createMemo(() => {
    const current = draft();
    const errors = patternStrategyErrors(current);
    const wantedName = current.name.trim().toLowerCase();
    if (
      wantedName &&
      getPatternStrategies().some(
        (strategy) =>
          strategy.id !== current.id && strategy.name.trim().toLowerCase() === wantedName,
      )
    ) {
      errors.unshift("Another saved strategy already uses this name.");
    }
    return errors;
  });

  const canSave = () => validationErrors().length === 0 && !isSavingPatternStrategies();

  const availablePatternOptions = createMemo(() => {
    const selected = new Set(draft().patterns.map((rule) => rule.pattern_id));
    return PATTERN_FAMILIES.flatMap((family) =>
      family.patterns
        .filter((pattern) => !selected.has(pattern.id))
        .map((pattern) => ({
          value: pattern.id,
          label: pattern.name,
          group: family.label,
        })),
    );
  });

  const updateDraft = (patch: Partial<SavedPatternStrategy>) => {
    setLocalError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const updateTradePlan = (patch: Partial<SavedPatternStrategy["trade_plan"]>) => {
    setLocalError(null);
    setDraft((prev) => ({ ...prev, trade_plan: { ...prev.trade_plan, ...patch } }));
  };

  const addPattern = (patternId: string | null) => {
    if (!patternId) return;
    setDraft((prev) => {
      if (prev.patterns.length >= MAX_PATTERN_RULES) return prev;
      if (prev.patterns.some((rule) => rule.pattern_id === patternId)) return prev;
      return { ...prev, patterns: [...prev.patterns, defaultPatternRule(patternId)] };
    });
  };

  const applyQuickPreset = (preset: PatternQuickPreset) => {
    setLocalError(null);
    setDraft((prev) => ({
      ...prev,
      match_mode: "any",
      patterns: preset.patternIds.map((patternId) => defaultPatternRule(patternId)),
    }));
  };

  const updateRule = (index: number, patch: Partial<SavedPatternStrategy["patterns"][number]>) => {
    setLocalError(null);
    setDraft((prev) => ({
      ...prev,
      patterns: prev.patterns.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)),
    }));
  };

  const removeRule = (index: number) => {
    setLocalError(null);
    setDraft((prev) => ({
      ...prev,
      patterns: prev.patterns.filter((_rule, i) => i !== index),
    }));
  };

  const moveRule = (index: number, delta: -1 | 1) => {
    setLocalError(null);
    setDraft((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.patterns.length) return prev;
      const patterns = [...prev.patterns];
      [patterns[index], patterns[target]] = [patterns[target]!, patterns[index]!];
      return { ...prev, patterns };
    });
  };

  const selectSaved = (strategy: SavedPatternStrategy) => {
    setLocalError(null);
    setDraft(clonePatternStrategy(strategy));
  };

  const startNew = () => {
    setLocalError(null);
    setDraft(newPatternStrategyDraft());
  };

  const handleDelete = async () => {
    const current = draft();
    if (!isSavedDraft()) return;
    if (!window.confirm(`Delete pattern strategy "${current.name}"?`)) return;
    try {
      await deletePatternStrategy(current.id);
      setDraft(newPatternStrategyDraft());
      setLocalError(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to delete strategy");
    }
  };

  const persistDraft = async (): Promise<SavedPatternStrategy | null> => {
    const errors = validationErrors();
    if (errors.length > 0) return null;
    const clean: SavedPatternStrategy = {
      ...clonePatternStrategy(draft()),
      name: draft().name.trim(),
      description: draft().description.trim(),
    };
    // The fallback id is not an identity: saving the current combo must not
    // overwrite an unrelated saved strategy that happens to carry it.
    if (clean.id === CURRENT_PATTERN_COMBO_ID && !savedDraft()) {
      clean.id = createPatternStrategyId();
    }
    try {
      await savePatternStrategy(clean);
      setDraft(clonePatternStrategy(clean));
      setLocalError(null);
      return clean;
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to save strategy");
      return null;
    }
  };

  const handleSaveOnly = async () => {
    await persistDraft();
  };

  const handleSaveApply = async () => {
    const saved = await persistDraft();
    if (!saved) return;
    props.onApply(saved);
    props.onClose();
  };

  const handleSaveRun = async () => {
    const saved = await persistDraft();
    if (!saved) return;
    props.onApply(saved);
    props.onClose();
    queueMicrotask(() => props.onRun?.(saved));
  };

  const sideText = () => patternSideLabel(draft());
  const timeframe = () => patternTimeframeOf(draft().trade_plan);
  const exitMode = () => patternExitModeOf(draft().trade_plan);
  const rrTarget = () => patternRrTargetOf(draft().trade_plan);

  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title="Pattern Strategy Builder"
      size={1180}
      padding={0}
      data-testid="pattern-strategy-builder"
      style={{ width: "min(1180px, calc(100vw - 24px))", "max-width": "1180px" }}
    >
      <Box
        className="flex min-h-0 flex-col bg-fin-bg text-fin-text"
        style={{ height: "min(760px, calc(100dvh - 140px))" }}
      >
        <Box className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[215px_minmax(0,1fr)_285px]">
          {/* ── Saved strategy library ─────────────────────────────────── */}
          <Box
            className="flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto border-b border-fin-border bg-fin-surface p-2 lg:border-b-0 lg:border-r"
            data-testid="pattern-strategy-library"
          >
            <Box className="flex items-center justify-between gap-2">
              <Text size="xs" fw={700} className={FIELD_LABEL}>
                Saved strategies
              </Text>
              <Button
                size="xs"
                variant="light"
                onClick={startNew}
                data-testid="pattern-strategy-new-btn"
              >
                + New
              </Button>
            </Box>
            <Show when={arePatternStrategiesLoading()}>
              <Text size="xs" c="dimmed">
                Loading saved strategies…
              </Text>
            </Show>
            <Show when={libraryError()}>
              {(error) => (
                <Alert color="warning" variant="light" data-testid="pattern-strategy-load-error">
                  <Box className="flex flex-col gap-1">
                    <Text size="xs" fw={600}>
                      {error().title}
                    </Text>
                    <Text size="xs">{error().detail}</Text>
                    <Show when={error().retryable}>
                      <Button
                        size="xs"
                        variant="subtle"
                        onClick={() => void loadPatternStrategies(true)}
                      >
                        Retry
                      </Button>
                    </Show>
                  </Box>
                </Alert>
              )}
            </Show>
            <Show
              when={getPatternStrategies().length > 0}
              fallback={
                <Show when={!libraryError()}>
                  <Text size="xs" c="dimmed" data-testid="pattern-strategy-empty-library">
                    No saved combos yet. Build one and click Save &amp; Apply.
                  </Text>
                </Show>
              }
            >
              <Box className="flex flex-col gap-1">
                <For each={getPatternStrategies()}>
                  {(saved) => (
                    <button
                      type="button"
                      onClick={() => selectSaved(saved)}
                      aria-pressed={saved.id === selectedSavedId()}
                      data-testid={`pattern-strategy-item-${saved.id}`}
                      data-selected={saved.id === selectedSavedId() ? "true" : "false"}
                      className="flex w-full flex-col items-start gap-0.5 rounded-fin border px-2 py-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-primary"
                      style={{
                        "border-color":
                          saved.id === selectedSavedId() ? palette.PRIMARY : palette.BORDER,
                        "background-color":
                          saved.id === selectedSavedId() ? palette.SURFACE_ALT : palette.SURFACE,
                      }}
                    >
                      <Text size="xs" fw={600} className="max-w-full truncate">
                        {saved.name || "Untitled strategy"}
                      </Text>
                      <Text size="xs" c="dimmed" className="max-w-full truncate text-ui-micro">
                        {saved.patterns.length} pattern{saved.patterns.length === 1 ? "" : "s"} ·{" "}
                        {patternSideLabel(saved)}
                      </Text>
                    </button>
                  )}
                </For>
              </Box>
            </Show>
          </Box>

          {/* ── Combo builder ─────────────────────────────────────────── */}
          <Box
            className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto p-3"
            data-testid="pattern-strategy-editor"
          >
            <Box className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <Box className="flex min-w-0 flex-col gap-1">
                <Text size="xs" className={FIELD_LABEL}>
                  Strategy name
                </Text>
                <TextInput
                  size="sm"
                  value={draft().name}
                  onChange={(value) => updateDraft({ name: value })}
                  placeholder="e.g. Bear Flag Day Short"
                  aria-label="Strategy name"
                  data-testid="pattern-strategy-name-input"
                />
              </Box>
              <Box className="flex min-w-0 flex-col gap-1">
                <Text size="xs" className={FIELD_LABEL}>
                  Description
                </Text>
                <TextInput
                  size="sm"
                  value={draft().description}
                  onChange={(value) => updateDraft({ description: value })}
                  placeholder="Optional note"
                  aria-label="Description"
                  data-testid="pattern-strategy-description-input"
                />
              </Box>
            </Box>

            <Show when={validationErrors().length > 0}>
              <Alert
                color="warning"
                variant="light"
                title="Fix these before saving"
                data-testid="pattern-builder-validation"
              >
                <Box className="flex flex-col gap-0.5">
                  <For each={validationErrors()}>
                    {(message) => <Text size="xs">{message}</Text>}
                  </For>
                </Box>
              </Alert>
            </Show>

            <Box
              className="flex min-w-0 flex-col gap-2 rounded-fin border border-fin-border bg-fin-surface p-2.5"
              data-testid="pattern-builder-rules"
            >
              <Box className="flex flex-wrap items-center justify-between gap-2">
                <Box className="flex min-w-0 flex-col gap-0.5">
                  <Text size="sm" fw={700}>
                    Entry rules
                  </Text>
                  <Text size="xs" c="dimmed">
                    Evaluate every pattern on the completed {timeframe()} bar close.
                  </Text>
                </Box>
                <SegmentedControl
                  size="xs"
                  value={draft().match_mode}
                  onChange={(value) =>
                    updateDraft({ match_mode: value as PatternComboMode })
                  }
                  data={PATTERN_MATCH_MODE_OPTIONS}
                  data-testid="pattern-match-mode"
                />
              </Box>
              <Box
                className="flex flex-wrap items-center gap-1.5"
                data-testid="pattern-wm-presets"
              >
                <Text size="xs" c="dimmed">
                  W/M presets:
                </Text>
                <For each={PATTERN_QUICK_PRESETS}>
                  {(preset) => (
                    <Button
                      size="xs"
                      variant="light"
                      onClick={() => applyQuickPreset(preset)}
                      data-testid={`pattern-preset-${preset.id}`}
                    >
                      {preset.label}
                    </Button>
                  )}
                </For>
              </Box>

              <Show
                when={draft().patterns.length > 0}
                fallback={
                  <Box
                    className="rounded-fin border border-dashed border-fin-border px-3 py-4 text-center"
                    data-testid="pattern-builder-empty-rules"
                  >
                    <Text size="xs" c="dimmed">
                      No patterns yet — add your first pattern below.
                    </Text>
                  </Box>
                }
              >
                <Box className="flex flex-col gap-1.5">
                  <For each={draft().patterns}>
                    {(rule, index) => {
                      const familyLabel = () => patternFamilyLabel(rule.pattern_id);
                      return (
                        <>
                          <Box
                            className="flex min-w-0 flex-col gap-2 rounded-fin border border-fin-border bg-fin-bg p-2"
                            data-testid={`pattern-rule-${rule.pattern_id}`}
                          >
                            <Box className="flex min-w-0 items-center gap-2">
                              <Box className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                                <Text
                                  size="xs"
                                  c="dimmed"
                                  className="font-mono"
                                  aria-hidden="true"
                                >
                                  #{index() + 1}
                                </Text>
                                <Text size="sm" fw={600} className="truncate">
                                  {patternName(rule.pattern_id)}
                                </Text>
                                <Badge
                                  size="xs"
                                  variant="outline"
                                  style={{ color: directionColor(patternDirection(rule.pattern_id)) }}
                                >
                                  {patternDirectionLabel(patternDirection(rule.pattern_id))}
                                </Badge>
                                <Badge size="xs" variant="light" color="gray">
                                  {familyLabel()}
                                </Badge>
                              </Box>
                              <Box className="flex shrink-0 items-center gap-1">
                                <Button
                                  size="xs"
                                  variant="subtle"
                                  onClick={() => moveRule(index(), -1)}
                                  disabled={index() === 0}
                                  aria-label={`Move ${patternName(rule.pattern_id)} earlier`}
                                  title="Move earlier"
                                  data-testid={`move-up-${rule.pattern_id}`}
                                >
                                  ↑
                                </Button>
                                <Button
                                  size="xs"
                                  variant="subtle"
                                  onClick={() => moveRule(index(), 1)}
                                  disabled={index() === draft().patterns.length - 1}
                                  aria-label={`Move ${patternName(rule.pattern_id)} later`}
                                  title="Move later"
                                  data-testid={`move-down-${rule.pattern_id}`}
                                >
                                  ↓
                                </Button>
                                <Button
                                  size="xs"
                                  variant="subtle"
                                  color="error"
                                  onClick={() => removeRule(index())}
                                  data-testid={`remove-pattern-${rule.pattern_id}`}
                                  aria-label={`Remove ${patternName(rule.pattern_id)}`}
                                >
                                  Remove
                                </Button>
                              </Box>
                            </Box>
                            <Box className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_130px]">
                              <Box className="flex flex-col gap-1">
                                <Text size="xs" className={FIELD_LABEL}>
                                  Signal status
                                </Text>
                                <Select
                                  size="sm"
                                  value={rule.status}
                                  onChange={(value) =>
                                    value &&
                                    updateRule(index(), {
                                      status: value as PatternRuleStatus,
                                    })
                                  }
                                  data={PATTERN_RULE_STATUS_OPTIONS}
                                  aria-label={`Signal status for ${patternName(rule.pattern_id)}`}
                                  data-testid={`pattern-rule-status-${index()}`}
                                />
                              </Box>
                              <Box className="flex flex-col gap-1">
                                <Text size="xs" className={FIELD_LABEL}>
                                  Min confidence %
                                </Text>
                                <NumberInput
                                  size="sm"
                                  value={rule.min_confidence}
                                  min={0}
                                  max={100}
                                  step={5}
                                  hideControls
                                  onChange={(value) =>
                                    updateRule(index(), {
                                      min_confidence: Math.min(
                                        100,
                                        Math.max(0, Number(value) || 0),
                                      ),
                                    })
                                  }
                                  aria-label={`Minimum confidence for ${patternName(rule.pattern_id)}`}
                                  data-testid={`pattern-rule-confidence-${index()}`}
                                />
                              </Box>
                            </Box>
                          </Box>
                          <Show when={index() < draft().patterns.length - 1}>
                            <Box className="flex items-center gap-2 px-1">
                              <span className="h-px flex-1 bg-fin-border" />
                              <span
                                className="rounded-full border border-fin-border bg-fin-surface-alt px-2 py-0.5 font-mono text-ui-micro font-bold text-fin-text"
                                data-testid={`pattern-rule-joiner-${index()}`}
                              >
                                {draft().match_mode === "all" ? "AND" : "OR"}
                              </span>
                              <span className="h-px flex-1 bg-fin-border" />
                            </Box>
                          </Show>
                        </>
                      );
                    }}
                  </For>
                </Box>
              </Show>

              <Box className="flex min-w-0 flex-col gap-1">
                <Text size="xs" className={FIELD_LABEL}>
                  Add pattern
                </Text>
                <Select
                  size="sm"
                  value=""
                  onChange={(value) => addPattern(value)}
                  data={availablePatternOptions()}
                  aria-label="Add pattern"
                  placeholder={
                    atRuleLimit()
                      ? `Rule limit reached (${MAX_PATTERN_RULES})`
                      : availablePatternOptions().length > 0
                        ? "Search or pick a pattern to add…"
                        : "All patterns selected"
                  }
                  disabled={availablePatternOptions().length === 0 || atRuleLimit()}
                  data-testid="pattern-builder-add-pattern"
                />
                <Show when={atRuleLimit()}>
                  <Text size="xs" c="dimmed" data-testid="pattern-builder-rule-limit">
                    {MAX_PATTERN_RULES}-rule limit reached. Remove a pattern to add another.
                  </Text>
                </Show>
              </Box>
            </Box>

            <Box
              className="flex min-w-0 flex-col gap-2 rounded-fin border border-fin-border bg-fin-surface p-2.5"
              data-testid="pattern-builder-trade-plan"
            >
              <Text size="sm" fw={700}>
                Trade plan
              </Text>
              <Box className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <Box className="flex min-w-0 flex-col gap-1">
                  <Text size="xs" className={FIELD_LABEL}>
                    Side
                  </Text>
                  <Select
                    size="sm"
                    value={draft().trade_plan.side}
                    onChange={(value) =>
                      value &&
                      updateTradePlan({ side: value as PatternTradeSide })
                    }
                    data={PATTERN_SIDE_OPTIONS}
                    aria-label="Trade side"
                    data-testid="pattern-side-select"
                  />
                </Box>
                <Box className="flex min-w-0 flex-col gap-1">
                  <Text size="xs" className={FIELD_LABEL}>
                    Timeframe
                  </Text>
                  <Select
                    size="sm"
                    value={timeframe()}
                    onChange={(value) =>
                      value &&
                      updateTradePlan({ timeframe: value as PatternTimeframe })
                    }
                    data={PATTERN_TIMEFRAME_OPTIONS}
                    aria-label="Pattern timeframe"
                    data-testid="pattern-timeframe-select"
                  />
                </Box>
                <Box className="flex min-w-0 flex-col gap-1">
                  <Text size="xs" className={FIELD_LABEL}>
                    Exit mode
                  </Text>
                  <SegmentedControl
                    size="sm"
                    value={exitMode()}
                    onChange={(value) =>
                      updateTradePlan({ exit_mode: value as PatternExitMode })
                    }
                    data={PATTERN_EXIT_MODE_OPTIONS}
                    aria-label="Exit mode"
                    data-testid="pattern-exit-mode"
                  />
                </Box>
                <Show when={exitMode() === "bracket"}>
                  <Box
                    className="flex min-w-0 flex-col gap-1"
                    data-testid="pattern-rr-field"
                  >
                    <Text size="xs" className={FIELD_LABEL}>
                      Reward : risk (1:x)
                    </Text>
                    <NumberInput
                      size="sm"
                      value={rrTarget()}
                      min={MIN_PATTERN_RR_TARGET}
                      max={MAX_PATTERN_RR_TARGET}
                      step={0.5}
                      decimalScale={1}
                      onChange={(value) => {
                        if (value === "") return;
                        updateTradePlan({ rr_target: normalizePatternRrTarget(value) });
                      }}
                      aria-label="Bracket reward to risk"
                      data-testid="pattern-rr-input"
                    />
                  </Box>
                </Show>
                <Box className="flex min-w-0 flex-col gap-1">
                  <Text size="xs" className={FIELD_LABEL}>
                    Hold sessions
                  </Text>
                  <NumberInput
                    size="sm"
                    value={draft().trade_plan.holding_bars}
                    min={patternParamBounds("holding_bars").min}
                    max={patternParamBounds("holding_bars").max}
                    step={1}
                    onChange={(value) =>
                      updateTradePlan({
                        holding_bars: clampPatternParam(
                          "holding_bars",
                          Math.trunc(Number(value) || 1),
                        ),
                      })
                    }
                    aria-label="Hold sessions"
                    data-testid="pattern-hold-input"
                  />
                </Box>
                <Box className="flex min-w-0 flex-col gap-1">
                  <Text size="xs" className={FIELD_LABEL}>
                    Trade size (qty)
                  </Text>
                  <NumberInput
                    size="sm"
                    value={draft().trade_plan.trade_size}
                    min={patternParamBounds("trade_size").min}
                    max={patternParamBounds("trade_size").max}
                    step={1}
                    onChange={(value) =>
                      updateTradePlan({
                        trade_size: clampPatternParam(
                          "trade_size",
                          Math.trunc(Number(value) || 100),
                        ),
                      })
                    }
                    aria-label="Trade size (quantity)"
                    data-testid="pattern-size-input"
                  />
                </Box>
                <Box className="flex min-w-0 flex-col gap-1">
                  <Text size="xs" className={FIELD_LABEL}>
                    Stop loss % (0 = off)
                  </Text>
                  <NumberInput
                    size="sm"
                    value={draft().trade_plan.stop_loss_pct}
                    min={patternParamBounds("stop_loss_pct").min}
                    max={patternParamBounds("stop_loss_pct").max}
                    step={0.25}
                    onChange={(value) =>
                      updateTradePlan({
                        stop_loss_pct: clampPatternParam("stop_loss_pct", Number(value) || 0),
                      })
                    }
                    aria-label="Stop loss percent"
                    data-testid="pattern-sl-input"
                  />
                </Box>
                <Box className="flex min-w-0 flex-col gap-1">
                  <Text size="xs" className={FIELD_LABEL}>
                    Take profit % (0 = off)
                  </Text>
                  <NumberInput
                    size="sm"
                    value={draft().trade_plan.take_profit_pct}
                    min={patternParamBounds("take_profit_pct").min}
                    max={patternParamBounds("take_profit_pct").max}
                    step={0.5}
                    onChange={(value) =>
                      updateTradePlan({
                        take_profit_pct: clampPatternParam("take_profit_pct", Number(value) || 0),
                      })
                    }
                    aria-label="Take profit percent"
                    data-testid="pattern-tp-input"
                  />
                </Box>
              </Box>
            </Box>
            <Show when={localError()}>
              {(message) => (
                <Alert color="error" variant="light" data-testid="pattern-builder-local-error">
                  <Text size="xs">{message()}</Text>
                </Alert>
              )}
            </Show>
          </Box>

          {/* ── Live summary ──────────────────────────────────────────── */}
          <Box
            className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto border-t border-fin-border bg-fin-surface p-3 lg:border-l lg:border-t-0"
            data-testid="pattern-strategy-summary"
          >
            <Box className="flex flex-col gap-1">
              <Text size="xs" fw={700} className={FIELD_LABEL}>
                Summary
              </Text>
              <Text size="sm" fw={700} className="break-words">
                {draft().name.trim() || "Untitled combo"}
              </Text>
              <Text size="xs" c="dimmed">
                {draft().patterns.length} pattern{draft().patterns.length === 1 ? "" : "s"} ·{" "}
                {draft().match_mode === "all" ? "ALL (AND)" : "ANY (OR)"}
              </Text>
            </Box>

            <Box className="flex flex-col gap-2 rounded-fin border border-fin-border bg-fin-bg p-2.5">
              <Text size="xs" className={FIELD_LABEL}>
                Combo
              </Text>
              <Show
                when={draft().patterns.length > 0}
                fallback={
                  <Text size="xs" c="dimmed">
                    Pick one or more patterns.
                  </Text>
                }
              >
                <Box className="flex flex-wrap items-center gap-1.5">
                  <For each={draft().patterns}>
                    {(rule, index) => (
                      <>
                        <Show when={index() > 0}>
                          <span
                            className="rounded-full border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 font-mono text-ui-micro font-bold"
                            style={{ color: palette.TEXT_MUTED }}
                          >
                            {draft().match_mode === "all" ? "AND" : "OR"}
                          </span>
                        </Show>
                        <span
                          className="inline-flex items-center gap-1 rounded-fin border border-fin-border bg-fin-surface px-1.5 py-1 text-ui-micro font-semibold"
                          data-testid={`summary-pattern-${rule.pattern_id}`}
                        >
                          <span
                            className="inline-block size-1.5 rounded-full"
                            style={{
                              "background-color": directionColor(
                                patternDirection(rule.pattern_id),
                              ),
                            }}
                          />
                          {patternName(rule.pattern_id)}
                        </span>
                      </>
                    )}
                  </For>
                </Box>
              </Show>
              <Box className="flex flex-wrap items-center gap-1.5">
                <Badge
                  size="xs"
                  variant="light"
                  color={sideText() === "Short" ? "error" : sideText() === "Long" ? "success" : "warning"}
                >
                  {sideText()}
                </Badge>
                <Badge size="xs" variant="light" color="gray">
                  Entry · Next open
                </Badge>
                <Badge size="xs" variant="light" color="gray">
                  Timeframe · {timeframe()}
                </Badge>
                <Badge size="xs" variant="light" color="gray">
                  Exit ·{" "}
                  {exitMode() === "bracket"
                    ? `Bracket ${formatPatternRr(rrTarget())}`
                    : draft().trade_plan.holding_bars === 1
                      ? "Same close"
                      : `${draft().trade_plan.holding_bars} sessions`}
                </Badge>
              </Box>
            </Box>

            <Box className="flex flex-col gap-1.5" data-testid="pattern-builder-plain-summary">
              <Text size="xs" className={FIELD_LABEL}>
                What this will do
              </Text>
              <Text size="xs" c="dimmed" className="leading-relaxed">
                {describePatternStrategy(draft())}
              </Text>
            </Box>

            <Box className="flex flex-col gap-2 rounded-fin border border-fin-border bg-fin-bg p-2.5">
              <Text size="xs" className={FIELD_LABEL}>
                Timeline
              </Text>
              <TimelineRow
                step="T close"
                text={`Evaluate ${draft().patterns.length === 1 ? patternName(draft().patterns[0]!.pattern_id) : "selected patterns"}`}
              />
              <TimelineRow
                step="T+1 open"
                text={`Enter ${sideText() === "Long" || sideText() === "Short" ? sideText().toLowerCase() : "trade"} at next session open`}
              />
              <TimelineRow
                step={
                  draft().trade_plan.holding_bars === 1
                    ? "T+1 close"
                    : `T+${draft().trade_plan.holding_bars} close`
                }
                text={
                  exitMode() === "bracket"
                    ? `Exit at ${formatPatternRr(rrTarget())} target, stop, or session close`
                    : "Exit at session close"
                }
              />
              <Show
                when={
                  exitMode() === "bracket" ||
                  draft().trade_plan.stop_loss_pct > 0 ||
                  draft().trade_plan.take_profit_pct > 0
                }
              >
                <TimelineRow
                  step="Intrabar"
                  text="SL / TP checked on high–low; SL wins if both touch"
                />
              </Show>
            </Box>
          </Box>
        </Box>

        {/* ── Footer actions ────────────────────────────────────────────── */}
        <Box className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-fin-border bg-fin-surface px-3 py-2">
          <Box className="flex items-center gap-2">
            <Show when={isSavedDraft()}>
              <Button
                size="sm"
                variant="subtle"
                color="error"
                onClick={() => void handleDelete()}
                data-testid="pattern-builder-delete"
              >
                Delete
              </Button>
            </Show>
            <Text size="xs" c="dimmed">
              {isSavedDraft()
                ? "Editing a saved strategy"
                : "New strategy — save it to reuse later"}
            </Text>
          </Box>
          <Box className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="subtle"
              color="secondary"
              onClick={props.onClose}
              data-testid="pattern-builder-cancel"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!canSave()}
              loading={isSavingPatternStrategies()}
              onClick={() => void handleSaveOnly()}
              title={canSave() ? undefined : validationErrors().join(" ")}
              data-testid="pattern-builder-save"
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="filled"
              disabled={!canSave()}
              onClick={() => void handleSaveApply()}
              title={canSave() ? undefined : validationErrors().join(" ")}
              data-testid="pattern-builder-save-apply"
            >
              Save &amp; Apply
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!canSave()}
              onClick={() => void handleSaveRun()}
              title={canSave() ? undefined : validationErrors().join(" ")}
              data-testid="pattern-builder-save-run"
            >
              Save &amp; Run
            </Button>
          </Box>
        </Box>
      </Box>
    </Modal>
  );
}

function TimelineRow(props: { step: string; text: string }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-16 shrink-0 font-mono text-ui-micro font-semibold text-fin-text-muted">
        {props.step}
      </span>
      <span className="min-w-0 text-ui-micro text-fin-text">{props.text}</span>
    </div>
  );
}

function patternFamilyLabel(patternId: string): string {
  for (const family of PATTERN_FAMILIES) {
    if (family.patterns.some((pattern) => pattern.id === patternId)) return family.label;
  }
  return "Pattern";
}
