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
      align="flex-start"
      role="alert"
      data-testid="screener-error-container"
      className="flex flex-1 flex-col items-start justify-center p-2"
    >
      {/* One left-aligned cluster: icon, title, message and Retry read as a
          single statement — never title at one edge and Retry ~panel-width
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
    </Stack>
  );
}
