// BacktestToolbar — always-visible control strip above the chart. Chart mode +
// Run/Reset live here; right-rail panels collapse from their own headers.
import { onCleanup, onMount } from "solid-js";
import { Button, Text, Box, ToolbarRow } from "@/ui";
import { IconPlayerPlay, IconLayoutGrid } from "@/components/common/Icons";
interface BacktestToolbarProps {
  strategyLabel: string;
  symbolCount: number;
  days: number;
  isRunning: boolean;
  canRun: boolean;
  chartMode: "all" | "trades";
  onChartModeChange: (mode: "all" | "trades") => void;
  onRun: () => void;
  onReset: () => void;
}

export function BacktestToolbar(props: BacktestToolbarProps) {
  const presetLabel = () => props.strategyLabel || "No strategy";
  const metaLabel = () =>
    `${props.symbolCount} symbol${props.symbolCount === 1 ? "" : "s"} · ${props.days}d`;
  // The full preset stays reachable on hover even when the visible text ellipsizes.
  const presetTitle = () => `${presetLabel()} · ${metaLabel()}`;

  // Ctrl/Cmd+Enter belongs to the toolbar (which owns Run and never collapses),
  // not the Config panel. Ignore presses inside an open dialog (e.g. the Pattern
  // Strategy Builder) and IME composition; consume the chord so it cannot also
  // trigger a focused control's default action.
  onMount(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
      if (event.isComposing) return;
      const target = event.target as Node | null;
      if (document.querySelector('[role="dialog"]')?.contains(target)) return;
      event.preventDefault();
      if (props.canRun && !props.isRunning) props.onRun();
    };
    document.addEventListener("keydown", handler);
    onCleanup(() => document.removeEventListener("keydown", handler));
  });

  return (
    <ToolbarRow
      gap={8}
      // R23: declared toolbar height h-12 = 48px (FIN_HEADER_H spec token; PaperChart min-h-12 precedent) — not an ad-hoc min-height floor.
      className="w-full px-2 py-2 h-12"
      style={{
        // Theme tokens (not fixed dark palette hexes) so the strip follows the
        // light/dark scheme like the panels below it.
        "background-color": "var(--color-fin-surface)",
        "border-bottom": "1px solid var(--color-fin-border)",
      }}
      data-testid="backtest-toolbar"
    >
      {/* The two buttons are one view switch: a labelled group whose items
          expose their selected state through aria-pressed. The test ids pin
          Buttons (not SegmentedControl), so the semantics live on the group. */}
      <Box role="group" aria-label="Chart mode" className="flex flex-shrink-0 items-center gap-1">
        <Button
          size="sm"
          variant={props.chartMode === "all" ? "filled" : "subtle"}
          color={props.chartMode === "all" ? "primary" : "secondary"}
          onClick={() => props.onChartModeChange("all")}
          aria-pressed={props.chartMode === "all"}
          data-testid="chart-mode-all"
          data-state={props.chartMode === "all" ? "active" : "inactive"}
        >
          All trades
        </Button>
        <Button
          size="sm"
          variant={props.chartMode === "trades" ? "filled" : "subtle"}
          color={props.chartMode === "trades" ? "primary" : "secondary"}
          onClick={() => props.onChartModeChange("trades")}
          aria-pressed={props.chartMode === "trades"}
          data-testid="chart-mode-trades"
          data-state={props.chartMode === "trades" ? "active" : "inactive"}
        >
          Per trade
        </Button>
      </Box>

      <Box className="flex min-w-0 flex-1 items-center gap-2">
        <Text
          size="xs"
          c="dimmed"
          span
          truncate
          fw={600}
          className="min-w-0"
          title={presetTitle()}
          data-testid="backtest-preset-label"
        >
          {presetLabel()}
        </Text>
        <Text size="xs" c="dimmed" span className="hidden flex-shrink-0 sm:inline">
          {metaLabel()}
        </Text>
      </Box>

      <Box className="ml-auto flex flex-shrink-0 items-center gap-2">
        {/* While running the visible label is "Running…": leave the name to
            the content instead of overriding it with "Run backtest" (2.5.3). */}
        <Button
          size="sm"
          variant="filled"
          onClick={props.onRun}
          disabled={!props.canRun || props.isRunning}
          loading={props.isRunning}
          leftSection={
            props.isRunning ? undefined : (
              <span className="hidden sm:inline-flex">
                <IconPlayerPlay size={12} />
              </span>
            )
          }
          aria-label={props.isRunning ? undefined : "Run backtest"}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          aria-description={
            !props.canRun && !props.isRunning ? "Select at least one symbol to run" : undefined
          }
          title={
            !props.canRun && !props.isRunning ? "Select at least one symbol to run" : undefined
          }
          data-testid="toolbar-run-btn"
        >
          {props.isRunning ? "Running…" : "Run"}
        </Button>
        <Button
          size="sm"
          variant="subtle"
          color="secondary"
          onClick={props.onReset}
          leftSection={<IconLayoutGrid size={12} />}
          aria-label="Reset layout"
          title="Reset layout"
          data-testid="toolbar-reset-layout"
        >
          <span className="hidden sm:inline">Reset layout</span>
        </Button>
      </Box>
    </ToolbarRow>
  );
}
