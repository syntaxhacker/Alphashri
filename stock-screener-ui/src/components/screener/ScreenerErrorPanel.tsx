import { Stack, Box, Text, Button } from "@/ui";
import { IconAlertCircle } from "./icons";

interface ScreenerErrorPanelProps {
  error: string;
  onRefresh: () => void;
}

export function ScreenerErrorPanel(props: ScreenerErrorPanelProps) {
  return (
    <Stack
      gap="sm"
      align="stretch"
      role="alert"
      data-testid="screener-error-container"
      className="flex flex-1 flex-col justify-center p-2"
    >
      <Box className="flex items-center justify-between gap-2">
        <Box className="flex items-center gap-2">
          <span aria-hidden="true">
            <IconAlertCircle size={18} />
          </span>
          <Text fw={600} size="sm">
            Screener failed to load
          </Text>
        </Box>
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
    </Stack>
  );
}
