import {
  ErrorBoundary as SolidErrorBoundary,
  Show,
  Suspense,
  createSignal,
  type JSX,
} from "solid-js";
import { Box, Button, Text } from "@/ui";

interface LazyBoundaryProps {
  children?: JSX.Element;
  /** Short surface name used in the failure copy (e.g. "trade ledger"). */
  label?: string;
  /** Shown while the chunk loads; the same fallback the bare Suspense used. */
  fallback?: JSX.Element;
}

/**
 * Suspense for a code-split surface that also survives a failed chunk load.
 *
 * A rejected `lazy()` import leaves a bare `<Suspense>` pinned to its fallback
 * forever (the error has nowhere to go). This catches it and offers a retry.
 * A retry remounts the whole boundary via the attempt key instead of calling
 * the boundary's `reset()`: a remount re-runs the lazy `import()` (the failed
 * promise is cleared and the disposed lazy forgets its resource), and a second
 * failure is caught exactly like the first. A stale-chunk deploy can miss on
 * retry too, so a reload is offered next to it.
 */
export function LazyBoundary(props: LazyBoundaryProps) {
  const [attempt, setAttempt] = createSignal(1);
  return (
    // Keyed: the callback re-evaluates `props.children` per attempt, so each
    // retry gets a fresh lazy subtree and a fresh error boundary around it.
    <Show keyed when={attempt()}>
      {(_key) => (
        <SolidErrorBoundary
          fallback={() => (
            <Box
              role="alert"
              data-testid="lazy-boundary-error"
              className="flex flex-wrap items-center gap-2 p-2"
            >
              <Text size="xs" c="dimmed">
                Couldn't load {props.label ?? "this view"}. It may have been updated in a new
                deploy.
              </Text>
              <Button
                size="xs"
                variant="outline"
                data-testid="lazy-boundary-retry"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Try again
              </Button>
              <Button
                size="xs"
                variant="subtle"
                data-testid="lazy-boundary-reload"
                onClick={() => window.location.reload()}
              >
                Reload
              </Button>
            </Box>
          )}
        >
          <Suspense fallback={props.fallback ?? null}>{props.children}</Suspense>
        </SolidErrorBoundary>
      )}
    </Show>
  );
}
