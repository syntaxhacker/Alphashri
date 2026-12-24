import { createEffect, createSignal, onCleanup, Show, type Accessor } from "solid-js";
import { ApiError, CREDENTIAL_MISSING_MESSAGE } from "@/api/apiError";
import { Button, Text } from "@/ui";
import { cn } from "@/ui/cn";
import { IconAlertCircle } from "./Icons";

/**
 * The backend reports dependency outages as structured 503s
 * (`database_unavailable`, `tradingview_unavailable`, …) with a Retry-After,
 * and SSE streams as error events (`upstox_credential_missing`, …). One
 * notice renders every one of them the same honest way: a human sentence for
 * the code, never the raw JSON, and a Retry that stays disabled until the
 * server-declared wait has elapsed instead of hammering a dead dependency.
 */
export interface DegradedCopy {
  title: string;
  message: string;
}

const DEGRADED_COPY: Record<string, DegradedCopy> = {
  database_unavailable: {
    title: "Database unavailable",
    message: "The database is unavailable right now, so market data is paused. Retry shortly.",
  },
  tradingview_unavailable: {
    title: "TradingView unavailable",
    message: "The TradingView data source is temporarily unavailable. Retry shortly.",
  },
  upstox_credential_missing: {
    title: "Market data not configured",
    message: CREDENTIAL_MISSING_MESSAGE,
  },
  upstream_timeout: {
    title: "Market data timed out",
    message: "The market data provider did not answer in time. Retry shortly.",
  },
  rate_limited: {
    title: "Too many requests",
    message: "The server is rate limiting requests. Retry when the countdown ends.",
  },
};

/** Code -> human copy, or null when the code is not a known degraded state. */
export function degradedCodeCopy(code: string | null | undefined): DegradedCopy | null {
  return code ? (DEGRADED_COPY[code] ?? null) : null;
}

/** Anything a failed consumer might hold: the typed error, a plain one, or text. */
export type DegradedErrorLike =
  | ApiError
  | (Error & { retryAfterMs?: number | null })
  | string
  | null
  | undefined;

export function degradedCodeOf(error: DegradedErrorLike): string | null {
  return error instanceof ApiError ? error.code : null;
}

/** Server-declared wait in ms (Retry-After), or null when there is none. */
export function retryAfterMsOfError(error: DegradedErrorLike): number | null {
  const wait = error && typeof error === "object" ? error.retryAfterMs : null;
  return typeof wait === "number" && Number.isFinite(wait) && wait > 0 ? wait : null;
}

function messageOfError(error: DegradedErrorLike): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  return error.message || error.name || "Request failed";
}

/**
 * Title + sentence for any failure. A known code always wins over the raw
 * server sentence so the same outage reads the same on every screen; an
 * unknown code keeps the typed error's already-humanised message.
 */
export function degradedCopyForError(
  error: DegradedErrorLike,
  overrides: { title?: string; message?: string } = {},
): { title: string | null; message: string } {
  const codeCopy = degradedCodeCopy(degradedCodeOf(error));
  return {
    title: overrides.title ?? codeCopy?.title ?? null,
    message: overrides.message ?? codeCopy?.message ?? messageOfError(error),
  };
}

/** Whole seconds left before `deadlineMs` (0 once elapsed or without a deadline). */
export function retrySecondsLeft(deadlineMs: number | null, nowMs: number): number {
  if (deadlineMs == null) return 0;
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

/**
 * Live countdown for a Retry-After wait: the deadline restarts whenever the
 * error identity/value changes, and the 500ms tick stops itself once elapsed.
 */
export function createRetryCountdown(error: Accessor<DegradedErrorLike>) {
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [deadlineMs, setDeadlineMs] = createSignal<number | null>(null);

  createEffect(() => {
    const wait = retryAfterMsOfError(error());
    setDeadlineMs(wait == null ? null : Date.now() + wait);
    setNowMs(Date.now());
  });

  createEffect(() => {
    const deadline = deadlineMs();
    if (deadline == null) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= deadline) clearInterval(timer);
    }, 500);
    onCleanup(() => clearInterval(timer));
  });

  const secondsLeft = () => retrySecondsLeft(deadlineMs(), nowMs());
  return { secondsLeft, canRetry: () => secondsLeft() === 0 };
}

export interface RetryAfterButtonProps {
  error: DegradedErrorLike;
  onRetry?: () => void;
  label?: string;
  size?: "xs" | "sm";
  variant?: "filled" | "light" | "outline" | "subtle";
  "data-testid"?: string;
}

/**
 * Retry that respects the server's Retry-After: disabled with a live
 * "Retry in Ns" label until the wait elapses, enabled immediately otherwise.
 */
export function RetryAfterButton(props: RetryAfterButtonProps) {
  const { secondsLeft } = createRetryCountdown(() => props.error);
  return (
    <Button
      size={props.size ?? "xs"}
      variant={props.variant ?? "outline"}
      color="error"
      onClick={() => props.onRetry?.()}
      disabled={secondsLeft() > 0 || !props.onRetry}
      data-testid={props["data-testid"]}
    >
      {secondsLeft() > 0 ? `Retry in ${secondsLeft()}s` : (props.label ?? "Retry")}
    </Button>
  );
}

export interface DegradedNoticeProps {
  error: DegradedErrorLike;
  onRetry?: () => void;
  /** "band" = dense one-liner above data; "panel" = owns the surface. */
  layout?: "band" | "panel";
  /** Overrides the code-derived copy (e.g. a consumer's fixed wording). */
  title?: string;
  message?: string;
  retryLabel?: string;
  "data-testid"?: string;
  messageTestId?: string;
  retryTestId?: string;
  class?: string;
}

export function DegradedNotice(props: DegradedNoticeProps) {
  const copy = () => degradedCopyForError(props.error, { title: props.title, message: props.message });
  const panel = () => props.layout !== "band";

  return (
    <div
      role="alert"
      aria-live="polite"
      data-testid={props["data-testid"]}
      data-degraded-code={degradedCodeOf(props.error) ?? undefined}
      data-degraded-layout={panel() ? "panel" : "band"}
      class={cn(
        "font-mono min-w-0",
        panel()
          ? "flex flex-col items-center justify-center gap-2 rounded-sm border border-fin-border bg-fin-surface p-4 text-center"
          : "flex items-center gap-1 rounded-sm border border-fin-border border-l-[3px] border-l-fin-negative bg-fin-surface px-2 py-0.5",
        props.class,
      )}
    >
      <IconAlertCircle size={panel() ? 20 : 14} />
      <Show when={copy().title}>
        {(title) => (
          <Text size="xs" fw={600} c="error" class="shrink-0">
            {title()}
          </Text>
        )}
      </Show>
      <Text
        size="xs"
        c="dimmed"
        data-testid={props.messageTestId}
        class={panel() ? "max-w-[60ch]" : "flex-1 min-w-0"}
      >
        {copy().message}
      </Text>
      <Show when={props.onRetry}>
        <RetryAfterButton
          error={props.error}
          onRetry={props.onRetry}
          label={props.retryLabel}
          variant={panel() ? "filled" : "subtle"}
          data-testid={props.retryTestId}
        />
      </Show>
    </div>
  );
}
