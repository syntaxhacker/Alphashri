import { Alert, Button, Text } from "@/ui";
import type { RetryCountdown } from "@/hooks/useRetryCountdown";

export interface RateLimitNoticeProps {
  /** Calm, specific copy from the shared 429 reader (already names the wait). */
  message: string;
  countdown: RetryCountdown;
  onRetry?: () => void;
  retryLabel?: string;
  testId?: string;
}

/**
 * One honest 429 surface: the specific message, plus a Retry that stays
 * disabled until the server's Retry-After has elapsed. Every rate-limited
 * feature renders this instead of a generic error so the user sees what is
 * busy and how long to wait, and cannot hammer the same limit.
 */
export function RateLimitNotice(props: RateLimitNoticeProps) {
  const testId = () => props.testId ?? "rate-limit-notice";
  return (
    <Alert
      color="warning"
      variant="light"
      data-testid={testId()}
      action={
        props.onRetry ? (
          <Button
            size="xs"
            variant="light"
            color="warning"
            disabled={props.countdown.blocked()}
            onClick={() => props.onRetry?.()}
            data-testid={`${testId()}-retry`}
          >
            {props.countdown.label(props.retryLabel)}
          </Button>
        ) : undefined
      }
    >
      <Text size="xs">{props.message}</Text>
    </Alert>
  );
}
