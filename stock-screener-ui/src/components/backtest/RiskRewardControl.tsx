import { createEffect, createSignal, For, onMount } from "solid-js";
import { Box } from "@/ui";

export type RiskRewardMode = "1:1" | "1:2" | "custom";

export interface RiskRewardPreset {
  mode: RiskRewardMode;
  label: string;
  /** null for Custom: TP stays explicit instead of SL × ratio. */
  ratio: number | null;
  testId: string;
}

export const RISK_REWARD_PRESETS: readonly RiskRewardPreset[] = [
  { mode: "1:1", label: "1:1", ratio: 1, testId: "risk-reward-preset-1-1" },
  { mode: "1:2", label: "1:2", ratio: 2, testId: "risk-reward-preset-1-2" },
  { mode: "custom", label: "Custom", ratio: null, testId: "risk-reward-preset-custom" },
];

export const DEFAULT_RISK_REWARD: RiskRewardMode = "1:2";

export function riskRewardRatio(mode: RiskRewardMode): number | null {
  return RISK_REWARD_PRESETS.find((preset) => preset.mode === mode)?.ratio ?? null;
}

/**
 * `risk_reward` may be absent (older saved configs) or numeric (legacy smc
 * schema). Both mean the default 1:2 preset with backend-derived TP; only an
 * explicit `"custom"` token puts TP under manual control.
 */
export function normalizeRiskReward(value: unknown): RiskRewardMode {
  if (value === "1:1" || value === 1) return "1:1";
  if (value === "1:2" || value === 2) return "1:2";
  if (value === "custom") return "custom";
  return DEFAULT_RISK_REWARD;
}

/**
 * Decide from the generated backend schema whether a strategy takes the
 * string-mode RiskRewardControl or a numeric `risk_reward` ParamInput.
 * Undeclared `risk_reward` (legacy strategies like orb/ema_cross) still uses
 * the preset control; an explicitly numeric declaration (smc 1.5) must never
 * be rewritten to a `"1:2"` string.
 */
export function usesPresetRiskReward(
  schema: ReadonlyArray<{ key: string; default: unknown; options?: readonly string[] | null }>,
): boolean {
  const param = schema.find((p) => p.key === "risk_reward");
  if (!param) return true;
  return typeof param.default === "string" || Boolean(param.options?.includes("1:2"));
}

export function RiskRewardControl(props: {
  value: RiskRewardMode;
  onChange: (mode: RiskRewardMode) => void;
  disabled?: boolean;
}) {
  let groupEl: HTMLDivElement | undefined;
  const [activeIndex, setActiveIndex] = createSignal(
    Math.max(RISK_REWARD_PRESETS.findIndex((preset) => preset.mode === props.value), 0),
  );
  const buttons = () =>
    Array.from(groupEl?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? []);
  const syncTabStops = () => {
    buttons().forEach((button, index) => {
      button.tabIndex = !props.disabled && index === Math.min(activeIndex(), buttons().length - 1) ? 0 : -1;
    });
  };
  createEffect(() => {
    void props.value;
    void props.disabled;
    setActiveIndex(Math.max(RISK_REWARD_PRESETS.findIndex((preset) => preset.mode === props.value), 0));
    queueMicrotask(syncTabStops);
  });
  onMount(syncTabStops);

  const handleKeyDown = (e: KeyboardEvent) => {
    if (props.disabled) return;
    const list = buttons();
    if (list.length === 0) return;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const current = Math.max(list.indexOf(document.activeElement as HTMLButtonElement), 0);
    const direction = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const next = (current + direction + list.length) % list.length;
    setActiveIndex(next);
    syncTabStops();
    list[next].focus();
    props.onChange(RISK_REWARD_PRESETS[next].mode);
  };

  return (
    <Box
      ref={(el: HTMLDivElement) => (groupEl = el)}
      role="radiogroup"
      aria-label="Risk reward"
      aria-disabled={props.disabled || undefined}
      inert={props.disabled || undefined}
      className="flex min-w-0 items-center gap-1"
      data-testid="risk-reward-control"
      onKeyDown={handleKeyDown}
    >
      <For each={RISK_REWARD_PRESETS}>{(preset) => (
        <button
          type="button"
          role="radio"
          aria-checked={props.value === preset.mode}
          data-testid={preset.testId}
          onClick={() => !props.disabled && props.onChange(preset.mode)}
          className={`h-7 rounded-[6px] border px-2 text-xs font-semibold ${
            props.value === preset.mode
              ? "border-fin-border-warning bg-fin-state-selected text-fin-text-selected"
              : "border-fin-border text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text"
          }`}
        >
          {preset.label}
        </button>
      )}</For>
    </Box>
  );
}
