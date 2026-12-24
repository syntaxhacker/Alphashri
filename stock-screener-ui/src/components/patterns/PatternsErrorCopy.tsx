import { createEffect, Show } from "solid-js";
import { Alert } from "@/ui";

/** Fixed human copy for every Patterns failure surface. */
export const PATTERNS_LOAD_ERROR_COPY = "Patterns could not be loaded. Try again.";
/** Actionable connection hint for an Upstox credential outage. */
export const UPSTOX_CONNECT_HINT =
  "Upstox isn't connected. Connect Upstox in Settings → Brokers, then retry.";

const CREDENTIAL_CODES = new Set([
  "upstox_credential_missing",
  "upstox_auth_required",
  "credential_missing",
]);

/** Whether a failure detail or code means Upstox must be connected first. */
export function isUpstoxCredentialFailure(
  detail?: string | null,
  code?: string | null,
): boolean {
  if (code && CREDENTIAL_CODES.has(code)) return true;
  if (!detail) return false;
  const lower = detail.toLowerCase();
  return (
    lower.includes("upstox_credential_missing") ||
    (lower.includes("upstox") && lower.includes("credential")) ||
    lower.includes("upstox isn't connected") ||
    lower.includes("upstox_analytics_token") ||
    lower.includes("market data token not configured")
  );
}

// One console line per distinct detail across all Patterns surfaces, including
// repeated polls of the same failure.
const loggedDetails = new Set<string>();

export interface PatternsErrorCopyProps {
  /** Raw failure detail kept for diagnostics; never rendered. */
  detail?: string | null;
  /** Optional scope label (e.g. a timeframe) rendered as "{label} — {copy}". */
  label?: string;
  "data-testid"?: string;
}

/**
 * The one error surface for Patterns: renders the fixed copy and keeps the
 * raw detail in the console only, so a fixture/provider message (or any
 * other raw text) can never reach the page.
 */
export function PatternsErrorCopy(props: PatternsErrorCopyProps) {
  createEffect(() => {
    const detail = props.detail;
    if (!detail) return;
    const key = detail.trim();
    if (key && !loggedDetails.has(key)) {
      loggedDetails.add(key);
      console.error("[patterns]", detail);
    }
  });
  const copy = () =>
    props.label ? `${props.label} — ${PATTERNS_LOAD_ERROR_COPY}` : PATTERNS_LOAD_ERROR_COPY;
  return (
    <Alert color="error" data-testid={props["data-testid"]}>
      <span className="block">{copy()}</span>
      <Show when={isUpstoxCredentialFailure(props.detail)}>
        <span className="mt-1 block opacity-80">{UPSTOX_CONNECT_HINT}</span>
      </Show>
    </Alert>
  );
}
