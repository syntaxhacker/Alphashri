import { Box, Text } from "@/ui";
import { IconDatabaseOff } from "./icons";
import type { ScreenerEmptyProps } from "./types";

const HEADING = "No results found";

export function ScreenerEmpty(props: ScreenerEmptyProps) {
  // A custom message replaces the guidance line; the default must not repeat
  // the heading verbatim as its own description.
  const guidance = () =>
    props.message && props.message !== HEADING
      ? props.message
      : "Try a different screener, or widen the active filters.";
  return (
    <Box
      data-testid="screener-empty"
      id="screener-empty"
      role="status"
      className="flex flex-1 min-h-0 flex-col items-center justify-center gap-1 py-6 px-3"
    >
      <span aria-hidden="true">
        <IconDatabaseOff size={18} stroke={1.7} />
      </span>
      <Text fw={600} size="sm">
        {HEADING}
      </Text>
      <Text size="xs" c="dimmed" ta="center">
        {guidance()}
      </Text>
    </Box>
  );
}
