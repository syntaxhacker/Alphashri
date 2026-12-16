import { Alert } from "@/ui";

/** Fixed human copy for every Patterns failure surface. */
export const PATTERNS_LOAD_ERROR_COPY = "Patterns could not be loaded. Try again.";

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
  if (props.detail) console.error("[patterns]", props.detail);
  return (
    <Alert color="error" data-testid={props["data-testid"]}>
      {props.label ? `${props.label} — ${PATTERNS_LOAD_ERROR_COPY}` : PATTERNS_LOAD_ERROR_COPY}
    </Alert>
  );
}
