// BacktestProgress — stock loading UI shown while a backtest run is in flight.
import { createMemo, Show } from "solid-js";
import { Progress, Text, Stack } from "@/ui";

interface BacktestProgressProps {
  progress: {
    current: number;
    total: number;
    message: string;
  };
}

export function calcProgressPercent(current: number, total: number): number {
  return total > 0 ? (current / total) * 100 : 0;
}

export function BacktestProgress(props: BacktestProgressProps) {
  const percent = createMemo(() => calcProgressPercent(props.progress.current, props.progress.total));

  return (
    <Stack
      id="backtest-progress"
      className="backtest-progress p-2 rounded-fin border border-fin-border bg-fin-surface shadow-lg"
      spacing={1}
      style={{ "min-width": "280px" }}
      aria-busy="true"
      data-testid="progress-container"
    >
      <Stack direction="row" align="center" spacing={1}>
        <Text size="xs" fw={600}>Running...</Text>
        <div className="flex-1" />
        <Text size="xs" c="dimmed" className="font-mono" data-testid="progress-counter" style={{ "font-variant-numeric": "tabular-nums" }}>
          {props.progress.current}/{props.progress.total}
        </Text>
      </Stack>
      <Progress
        value={Math.max(0, Math.min(100, percent()))}
        data-testid="progress-fill"
        size="sm"
        radius="sm"
        transitionDuration={200}
        label={`Backtest progress ${props.progress.current}/${props.progress.total}`}
        // Progress renders `label` visibly as a chip as well as using it for
        // aria-label/aria-valuetext. The counter above already shows the same
        // text, so hide only the visual duplicate; the aria attributes stay.
        className="[&>span]:hidden"
      />
      <Show when={props.progress.message}>
        <div role="status" aria-live="polite" aria-atomic="true">
          <Text size="xs" c="dimmed" ta="center" data-testid="progress-message">
            {props.progress.message}
          </Text>
        </div>
      </Show>
    </Stack>
  );
}
