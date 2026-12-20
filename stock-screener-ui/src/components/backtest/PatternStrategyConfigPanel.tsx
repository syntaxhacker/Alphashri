import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Badge, Box, Button, Select, Text } from "@/ui";
import * as palette from "@/ui/palette";
import {
  describePatternStrategy,
  formatPatternRr,
  patternExitModeOf,
  patternName,
  patternRrTargetOf,
  patternSideLabel,
  patternStrategyTriggerLabel,
  patternTimeframeOf,
  paramsToPatternStrategy,
  patternDirection,
} from "@/config/patternStrategy";
import { getPatternStrategies, loadPatternStrategies } from "@/state/patternStrategies";
import type { SavedPatternStrategy } from "../../types/patternStrategy";
import { PatternStrategyBuilder } from "./PatternStrategyBuilder";

export interface PatternStrategyConfigPanelProps {
  params: Record<string, any>;
  onApplyPatternStrategy: (strategy: SavedPatternStrategy) => void;
  onRun: () => void;
}

const FIELD_LABEL = "text-ui-micro font-bold uppercase tracking-[0.5px] text-fin-text-muted";

function directionDotColor(patternId: string): string {
  const direction = patternDirection(patternId);
  if (direction === "bullish") return palette.POSITIVE;
  if (direction === "bearish") return palette.NEGATIVE;
  return palette.TEXT_MUTED;
}

export function PatternStrategyConfigPanel(props: PatternStrategyConfigPanelProps) {
  const [builderOpen, setBuilderOpen] = createSignal(false);

  createEffect(() => {
    void loadPatternStrategies();
  });

  const current = createMemo(() => paramsToPatternStrategy(props.params));
  const saved = () => getPatternStrategies();

  const currentSaved = createMemo(() => {
    // Only a params payload that explicitly carries a saved strategy id is
    // running that saved combo. The parser's fallback id (`current-pattern-combo`)
    // must not collide with a legacy saved combo of the same id.
    const savedId =
      typeof props.params.pattern_strategy_id === "string"
        ? props.params.pattern_strategy_id.trim()
        : "";
    if (!savedId) return undefined;
    return saved().find((strategy) => strategy.id === savedId);
  });
  const displayName = () =>
    currentSaved()?.name || current().name || "Custom pattern combo";
  const selectedValue = () => (currentSaved() ? current().id : "__current__");

  const presetOptions = createMemo(() => {
    const options: Array<{ value: string; label: string }> = [];
    // The select's value falls back to "__current__" whenever the params are not
    // a saved combo, so that option must exist even with zero patterns.
    if (!currentSaved()) {
      options.push({
        value: "__current__",
        label:
          current().patterns.length > 0 ? "Current custom combo" : "Current combo (no patterns)",
      });
    }
    for (const strategy of saved()) {
      options.push({ value: strategy.id, label: strategy.name || "Untitled strategy" });
    }
    return options;
  });

  const handlePresetChange = (value: string | null) => {
    if (!value) return;
    if (value === "__current__") {
      setBuilderOpen(true);
      return;
    }
    const found = saved().find((strategy) => strategy.id === value);
    if (found) props.onApplyPatternStrategy(found);
  };

  const side = () => patternSideLabel(current());
  const sideColor = () => {
    if (side() === "Long") return palette.POSITIVE;
    if (side() === "Short") return palette.NEGATIVE;
    return palette.WARNING;
  };

  return (
    <Box
      className="mt-2 flex min-w-0 flex-col gap-2"
      data-testid="pattern-strategy-panel"
    >
      <Box className="flex min-w-0 flex-col gap-1">
        <Text size="xs" fw={700} className={FIELD_LABEL}>
          Saved combo
        </Text>
        <Box className="flex min-w-0 items-center gap-2">
          <Box className="min-w-0 flex-1">
            <Select
              size="sm"
              value={selectedValue()}
              onChange={handlePresetChange}
              data={presetOptions()}
              placeholder="Choose a saved combo"
              data-testid="pattern-strategy-preset-select"
              aria-label="Saved pattern strategy"
            />
          </Box>
          <Button
            size="sm"
            variant="light"
            className="shrink-0 whitespace-nowrap"
            onClick={() => setBuilderOpen(true)}
            data-testid="open-pattern-strategy-builder"
          >
            Manage / New
          </Button>
        </Box>
      </Box>

      <Box
        className="flex min-w-0 flex-col gap-2 rounded-fin border border-fin-border bg-fin-bg p-2"
        data-testid="pattern-strategy-current-card"
      >
        <Box className="flex min-w-0 flex-wrap items-center justify-between gap-1">
          <Text size="sm" fw={600} className="min-w-0 truncate" title={displayName()}>
            {displayName()}
          </Text>
          <Badge size="xs" variant="light" style={{ color: sideColor() }}>
            {side()}
          </Badge>
        </Box>
        <Box className="flex flex-wrap items-center gap-1">
          <Show when={current().patterns.length === 0}>
            <Text size="xs" c="dimmed">
              No patterns selected yet.
            </Text>
          </Show>
          <For each={current().patterns}>
            {(rule, index) => (
              <>
                <Show when={index() > 0}>
                  <span className="font-mono text-ui-micro font-bold text-fin-text-muted">
                    {current().match_mode === "all" ? "AND" : "OR"}
                  </span>
                </Show>
                <span
                  className="inline-flex items-center gap-1 rounded-fin border border-fin-border bg-fin-surface px-1.5 py-0.5 text-ui-micro font-medium"
                  data-testid={`config-pattern-chip-${rule.pattern_id}`}
                  title={
                    rule.status === "confirmed"
                      ? "Confirmed breakout"
                      : rule.status === "forming"
                        ? "Forming (pre-breakout)"
                        : "Any active (includes forming)"
                  }
                >
                  <span
                    className="inline-block size-1.5 rounded-full"
                    style={{ "background-color": directionDotColor(rule.pattern_id) }}
                  />
                  {patternName(rule.pattern_id)}
                  <Show when={rule.status !== "confirmed"}>
                    <span style={{ color: palette.WARNING }}>
                      · {rule.status === "forming" ? "Forming" : "Any"}
                    </span>
                  </Show>
                </span>
              </>
            )}
          </For>
        </Box>
        <Text size="xs" c="dimmed" className="text-ui-micro" data-testid="pattern-strategy-current-meta">
          {[
            `${current().patterns.length} pattern${current().patterns.length === 1 ? "" : "s"}`,
            patternTimeframeOf(current().trade_plan),
            current().trade_plan.holding_bars === 1
              ? "Exit same-day close"
              : `Hold ${current().trade_plan.holding_bars} sessions`,
            current().trade_plan.stop_loss_pct > 0
              ? `SL ${current().trade_plan.stop_loss_pct}%`
              : null,
            current().trade_plan.take_profit_pct > 0
              ? `TP ${current().trade_plan.take_profit_pct}%`
              : null,
            patternExitModeOf(current().trade_plan) === "bracket"
              ? `bracket ${formatPatternRr(patternRrTargetOf(current().trade_plan))}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <Text size="xs" c="dimmed" className="text-ui-micro" title={describePatternStrategy(current())}>
          {current().patterns.length > 0
            ? `Trigger · ${patternStrategyTriggerLabel(current())}`
            : "No patterns selected"}
        </Text>
      </Box>

      <PatternStrategyBuilder
        opened={builderOpen()}
        onClose={() => setBuilderOpen(false)}
        seedStrategy={current()}
        onApply={props.onApplyPatternStrategy}
        onRun={props.onRun}
      />
    </Box>
  );
}
