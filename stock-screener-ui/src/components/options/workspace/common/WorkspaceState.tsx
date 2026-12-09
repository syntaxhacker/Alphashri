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
  id?: string;
  "data-testid"?: string;
  className?: string;
}

export function WorkspaceState(props: WorkspaceStateProps) {
  const ink = () => (props.kind === "error" ? OPTIONS_LOSS : OPTIONS_MUTED);
  const showAction = () => Boolean(props.onAction && props.actionLabel);
  const loading = () => props.kind === "loading";
  const isError = () => props.kind === "error";
  const message = () => props.message ?? MESSAGE[props.kind];

  return (
    <Box
      id={props.id}
      data-testid={props["data-testid"] ?? `workspace-state-${props.kind}`}
      role={loading() ? "status" : isError() ? "alert" : undefined}
      aria-live={loading() ? "polite" : undefined}
      aria-busy={loading() ? "true" : undefined}
      c={OPTIONS_TEXT}
      className={`flex min-h-0 min-w-0 items-center gap-2 px-2 py-1 ${props.className ?? ""}`}
    >
      <Show when={loading()}>
        <Loader size="xs" color="primary" aria-label="Loading options workspace" data-testid="workspace-state-spinner" />
      </Show>
      {/* Errors wrap: truncating a provider failure hides the actionable part,
          and a plain ellipsis has no reveal path. Other states stay one-line
          but carry the full text as their title. */}
      <Text
        component="span"
        size="xs"
        c={ink()}
        truncate={!isError()}
        title={message()}
        className={isError() ? "min-w-0 break-words" : undefined}
      >
        {message()}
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
