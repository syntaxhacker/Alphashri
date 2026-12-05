import { Box, Button, Text, ToolbarRow } from "@/ui";
import {
  OPTIONS_ACCENT,
  OPTIONS_MUTED,
  OPTIONS_PROFIT,
  OPTIONS_TEXT,
  OPTIONS_WARN,
} from "@/ui/palette";
import type { JSX } from "solid-js";
import { formatChainAsOf } from "@/utils/ui-helpers";

const STATUS_INK: Record<string, string> = {
  live: OPTIONS_PROFIT,
  delayed: OPTIONS_WARN,
  snapshot: OPTIONS_MUTED,
};

export interface WorkspaceToolbarProps {
  symbol: string;
  spot?: number;
  asOf?: string;
  expiry?: string;
  status?: string;
  onRefresh?: () => void;
  children?: JSX.Element;
  "data-testid"?: string;
  className?: string;
}

export function WorkspaceToolbar(props: WorkspaceToolbarProps) {
  const status = () => props.status ?? "snapshot";
  const statusInk = () => STATUS_INK[status()] ?? OPTIONS_MUTED;

  return (
    <ToolbarRow
      data-testid={props["data-testid"] ?? "options-toolbar"}
      className={`min-h-[30px] w-full flex-wrap px-2 xl:flex-nowrap ${props.className ?? ""}`}
      gap={8}
    >
      <Text
        component="span"
        data-testid="options-toolbar-symbol"
        c={OPTIONS_TEXT}
        fw="semibold"
        className="font-mono tabular-nums whitespace-nowrap"
      >
        {props.symbol}
      </Text>
      <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase">
        Spot
      </Text>
      <Text
        component="span"
        data-testid="options-toolbar-spot"
        c={OPTIONS_ACCENT}
        className="font-mono tabular-nums"
      >
        {props.spot == null ? "—" : props.spot.toLocaleString("en-IN")}
      </Text>
      <Box
        data-testid="options-toolbar-meta"
        className="flex min-w-0 flex-wrap items-center gap-1 xl:flex-nowrap"
      >
        <Box className="flex min-w-0 items-center gap-1">
          <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase">
            Chain as of
          </Text>
          <Text
            component="span"
            data-testid="options-toolbar-as-of"
            size="xs"
            c={OPTIONS_TEXT}
            className="font-mono tabular-nums whitespace-nowrap"
            title={props.asOf ?? undefined}
          >
            {formatChainAsOf(props.asOf)}
          </Text>
        </Box>
        <Box className="flex min-w-0 items-center gap-1">
          <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase">
            Expiry
          </Text>
          <Text
            component="span"
            data-testid="options-toolbar-expiry"
            size="xs"
            c={OPTIONS_TEXT}
            className="font-mono tabular-nums whitespace-nowrap"
          >
            {props.expiry ?? "—"}
          </Text>
        </Box>
      </Box>
      <Box
        className="ml-auto flex min-w-0 shrink-0 items-center gap-1"
        data-testid="options-toolbar-status"
        data-status={status()}
      >
        <Box
          data-testid="options-toolbar-status-dot"
          bg={statusInk()}
          className="h-1.5 w-1.5 shrink-0 rounded-full"
        />
        <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase" className="whitespace-nowrap">
          {status()}
        </Text>
      </Box>
      {props.onRefresh ? (
        <Button size="xs" variant="subtle" onClick={() => props.onRefresh?.()} data-testid="options-toolbar-refresh">
          Refresh
        </Button>
      ) : null}
      {props.children ? (
        <Box
          data-testid="options-toolbar-selectors"
          className="flex w-full min-w-0 items-center gap-1 lg:w-auto lg:shrink-0"
        >
          {props.children}
        </Box>
      ) : null}
    </ToolbarRow>
  );
}
