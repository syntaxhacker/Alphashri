import { Box, Text } from "@/ui";
import { OPTIONS_BORDER, OPTIONS_MUTED, OPTIONS_RAISED, OPTIONS_SURFACE, OPTIONS_TEXT } from "@/ui/palette";
import type { JSX } from "solid-js";
import { WorkspaceKicker } from "./WorkspaceKicker";

export interface WorkspacePanelProps {
  title: string;
  kicker?: string;
  actions?: JSX.Element;
  children?: JSX.Element;
  scroll?: boolean;
  "data-testid"?: string;
  className?: string;
}

export function WorkspacePanel(props: WorkspacePanelProps) {
  const testId = () => props["data-testid"] ?? "workspace-panel";

  return (
    <Box
      data-testid={testId()}
      bg={OPTIONS_SURFACE}
      c={OPTIONS_TEXT}
      className={`flex min-h-0 min-w-0 flex-col border ${props.className ?? ""}`}
      style={{ "border-color": OPTIONS_BORDER }}
    >
      <Box
        data-testid={`${testId()}-header`}
        bg={OPTIONS_RAISED}
        className="flex min-h-[30px] min-w-0 shrink-0 items-center justify-between gap-2 px-2 py-1"
      >
        <Box className="flex min-w-0 items-baseline gap-2">
          <WorkspaceKicker>{props.title}</WorkspaceKicker>
          {props.kicker ? (
            <Text component="span" size="xs" c={OPTIONS_MUTED} truncate>
              {props.kicker}
            </Text>
          ) : null}
        </Box>
        {props.actions ? <Box className="flex min-w-0 shrink-0 items-center gap-1">{props.actions}</Box> : null}
      </Box>
      <Box
        data-testid={`${testId()}-body`}
        className={`min-h-0 min-w-0 flex-1 p-2 ${props.scroll ? "overflow-y-auto" : "overflow-hidden"}`}
      >
        {props.children}
      </Box>
    </Box>
  );
}
