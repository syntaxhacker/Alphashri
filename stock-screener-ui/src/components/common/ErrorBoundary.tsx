import { ErrorBoundary as SolidErrorBoundary, createEffect, type JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import { BORDER, SURFACE, TEXT_MUTED } from "@/ui/palette";

interface ErrorBoundaryProps {
  children?: JSX.Element;
  /** Short surface name used in the fallback copy (e.g. "Market screener"). */
  label?: string;
  /** Changing this clears the error (e.g. when a new symbol is opened). */
  resetKey?: string | number | null;
}

/** Headline shown when the thrown value carries no trustworthy message. */
const FALLBACK_MESSAGE = "Something went wrong.";

/**
 * Recovers the value a component actually threw.
 *
 * Solid's ErrorBoundary wraps non-Error throws as `Error(message, { cause })`
 * (`castError` in solid-js): strings keep their text as the message, everything
 * else becomes "Unknown error". Unwrapping first is what lets the classifier
 * below see the original object or string instead of that synthetic Error.
 */
function unwrapThrown(error: unknown): unknown {
  if (!(error instanceof Error) || error.cause === undefined) return error;
  const cause = error.cause;
  const synthetic =
    error.message === "Unknown error" ||
    (typeof cause === "string" && cause === error.message);
  return synthetic ? cause : error;
}

/**
 * Turns anything a component can throw into one short, user-safe line.
 *
 * `Error.message` is trusted. For plain objects only string `detail`/`message`
 * fields are trusted: an API error body is useful there, an arbitrary object
 * is not. Everything else falls back to a fixed sentence. Raw strings are
 * deliberately excluded from the headline: they are often a serialized
 * payload or a Python dict repr, which belongs in "Technical detail", not in
 * the user-facing message.
 */
function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") {
    return error.message;
  }
  if (typeof error === "object" && error !== null) {
    for (const key of ["detail", "message"] as const) {
      const field = (error as Record<string, unknown>)[key];
      if (typeof field === "string" && field.trim() !== "") return field;
    }
  }
  return FALLBACK_MESSAGE;
}

/**
 * Raw value for the "Technical detail" disclosure. Never throws: JSON handles
 * most values, a replacer breaks cycles and expands Errors (which serialize to
 * `{}` otherwise), and `String()` is the last resort for BigInt et al.
 */
function stringifyError(error: unknown): string {
  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(error, (_key, value: unknown) => {
      if (value instanceof Error) {
        return { name: value.name, message: value.message, stack: value.stack };
      }
      if (typeof value === "object" && value !== null) {
        if (seen.has(value)) return "[Circular]";
        seen.add(value);
      }
      return value;
    });
    if (json !== undefined) return json;
  } catch {
    // Fall through to String() below.
  }
  try {
    return String(error);
  } catch {
    return "[unserializable error]";
  }
}

/**
 * Page/panel-level boundary. Keeps a render-time or lazy-chunk failure from
 * blanking the whole app and gives the user a retry path.
 *
 * Note: this cannot catch a browser-process crash (SIGILL/OOM) — no boundary
 * can. It covers JS/render/chunk errors, which are the blank-page cases we
 * can actually recover from.
 */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  let resetError: (() => void) | undefined;
  let prevResetKey = props.resetKey;
  createEffect(() => {
    const key = props.resetKey;
    if (key !== prevResetKey) {
      prevResetKey = key;
      resetError?.();
    }
  });

  return (
    <SolidErrorBoundary
      fallback={(error, reset) => {
        resetError = reset;
        const label = props.label ?? "this page";
        // Keep the stack in the console for debugging; the UI stays generic.
        // eslint-disable-next-line no-console
        console.error(`[ui-error-boundary] ${label} failed`, error);
        const thrown = unwrapThrown(error);
        return (
          <Box
            role="alert"
            data-testid="ui-error-boundary"
            className="flex flex-col items-start gap-2 p-4 m-2 min-h-[120px] border border-fin-border bg-fin-surface"
            style={{ "border-color": BORDER, "background-color": SURFACE }}
          >
            <Text size="sm" fw={700} c="dimmed" data-testid="ui-error-boundary-title">
              Something went wrong in {label}
            </Text>
            <Text
              size="xs"
              c="dimmed"
              data-testid="ui-error-boundary-message"
              style={{ color: TEXT_MUTED, "word-break": "break-word" }}
            >
              {describeError(thrown)}
            </Text>
            <details data-testid="ui-error-boundary-detail" className="w-full">
              <summary
                className="cursor-pointer select-none text-ui-micro"
                style={{ color: TEXT_MUTED }}
              >
                Technical detail
              </summary>
              <pre
                data-testid="ui-error-boundary-detail-raw"
                className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-micro"
                style={{ margin: 0, color: TEXT_MUTED, opacity: 0.9 }}
              >
                {stringifyError(thrown)}
              </pre>
            </details>
            <Box style={{ display: "flex", gap: "12px", "margin-top": "8px" }}>
              <Button size="xs" variant="outline" onClick={() => reset()} data-testid="ui-error-retry">
                Try again
              </Button>
              <Button
                size="xs"
                variant="subtle"
                onClick={() => window.location.reload()}
                data-testid="ui-error-reload"
              >
                Reload page
              </Button>
            </Box>
          </Box>
        );
      }}
    >
      {props.children}
    </SolidErrorBoundary>
  );
}
