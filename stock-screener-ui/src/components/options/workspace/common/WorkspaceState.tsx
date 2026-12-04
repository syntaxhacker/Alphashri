import { Show } from "solid-js";
import { Box, Button, Loader, Text } from "@/ui";
import { OPTIONS_LOSS, OPTIONS_MUTED, OPTIONS_TEXT } from "@/ui/palette";

export type WorkspaceStateKind = "loading" | "error" | "empty";

const MESSAGE: Record<WorkspaceStateKind, string> = {
  loading: "Loading",
  error: "Failed to load",
  empty: "No data",
};

export interface WorkspaceStateProps {
  kind: WorkspaceStateKind;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  "data-testid"?: string;
  className?: string;
}

export function WorkspaceState(props: WorkspaceStateProps) {
  const ink = () => (props.kind === "error" ? OPTIONS_LOSS : OPTIONS_MUTED);
  const showAction = () => Boolean(props.onAction && props.actionLabel);
  const loading = () => props.kind === "loading";

  return (
    <Box
      data-testid={props["data-testid"] ?? `workspace-state-${props.kind}`}
      role={loading() ? "status" : undefined}
      aria-live={loading() ? "polite" : undefined}
      aria-busy={loading() ? "true" : undefined}
      c={OPTIONS_TEXT}
      className={`flex min-h-0 min-w-0 items-center gap-2 px-2 py-1 ${props.className ?? ""}`}
    >
      <Show when={loading()}>
        <Loader size="xs" color="primary" aria-label="Loading options workspace" data-testid="workspace-state-spinner" />
      </Show>
      <Text component="span" size="xs" c={ink()} truncate>
        {props.message ?? MESSAGE[props.kind]}
      </Text>
      {showAction() ? (
        <Button
          size="xs"
          variant="subtle"
          data-testid="workspace-state-action"
          onClick={() => props.onAction?.()}
        >
          {props.actionLabel}
        </Button>
      ) : null}
    </Box>
  );
}
