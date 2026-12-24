import { Show } from "solid-js";
import { Stack, Box, Text, Button } from "@/ui";
import type { ApiError } from "@/api/apiError";
import { DegradedNotice, degradedCodeCopy } from "@/components/common/DegradedNotice";
import { IconAlertCircle } from "./icons";

interface ScreenerErrorPanelProps {
  error: string;
  /** Typed detail behind `error`; a known outage code renders the degraded notice. */
  apiError?: ApiError | null;
  onRefresh: () => void;
}

export function ScreenerErrorPanel(props: ScreenerErrorPanelProps) {
  // Only a recognised outage code gets the shared notice; an unknown failure
  // keeps the plain message (never a raw upstream body).
  const degraded = () =>
    props.apiError && degradedCodeCopy(props.apiError.code) ? props.apiError : null;
  return (
    <Stack
      gap="sm"
      align="flex-start"
      role="alert"
      data-testid="screener-error-container"
      className="flex flex-1 flex-col items-start justify-center p-2"
    >
      <Show
        when={degraded()}
        fallback={
          <>
            {/* One left-aligned cluster: icon, title, message and Retry read as
                a single statement — never title at one edge and Retry ~panel-width
                away via justify-between. */}
            <Box className="flex items-center gap-2">
              <span aria-hidden="true">
                <IconAlertCircle size={18} />
              </span>
              <Text fw={600} size="sm">
                Screener failed to load
              </Text>
              {/* Light (low-alpha tint + error text): never text on a solid fill. */}
              <Button
                onClick={props.onRefresh}
                variant="light"
                color="error"
                size="sm"
                data-testid="screener-retry-btn"
              >
                Retry
              </Button>
            </Box>
            <Text size="sm" c="dimmed">
              {props.error}
            </Text>
          </>
        }
      >
        {(typed) => (
          <DegradedNotice
            error={typed()}
            onRetry={props.onRefresh}
            class="w-full"
            data-testid="screener-degraded"
            retryTestId="screener-retry-btn"
          />
        )}
      </Show>
    </Stack>
  );
}
