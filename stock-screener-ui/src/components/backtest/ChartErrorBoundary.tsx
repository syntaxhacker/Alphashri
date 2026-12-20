// ChartErrorBoundary — keeps a chart crash from unmounting the whole page.
import { createEffect, createSignal, ErrorBoundary, Show, type JSX } from "solid-js";
import { Button, Text, Box } from "@/ui";

interface Props {
  children: JSX.Element;
  resetKey?: unknown;
}

export function ChartErrorBoundary(props: Props) {
  const [error, setError] = createSignal<Error | null>(null);

  // A new resetKey clears the captured error so the chart remounts and retries.
  createEffect(() => {
    void props.resetKey;
    setError(null);
  });

  // Retry remounts the boundary's children by clearing the captured error. If
  // the chart throws again the boundary simply catches it again.
  const retry = () => setError(null);

  return (
    <Show
      when={!error()}
      fallback={
        <Box
          data-testid="chart-error-boundary"
          data-error={String(error()?.message ?? error())}
          role="alert"
          className="flex h-full flex-col items-center justify-center gap-1 p-2"
        >
          <Text size="xs" c="error">
            Chart couldn't be displayed.
          </Text>
          <Text size="xs" c="dimmed">
            Retry, or change the selection to load a different chart.
          </Text>
          <Button
            size="xs"
            variant="subtle"
            color="error"
            onClick={retry}
            data-testid="chart-error-retry"
          >
            Retry
          </Button>
        </Box>
      }
    >
      <ErrorBoundary
        fallback={(err) => {
          setError(err);
          return null;
        }}
      >
        {props.children}
      </ErrorBoundary>
    </Show>
  );
}
