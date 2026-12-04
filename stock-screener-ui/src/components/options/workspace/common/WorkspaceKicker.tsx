import { Text } from "@/ui";
import { OPTIONS_MUTED } from "@/ui/palette";
import type { JSX } from "solid-js";

export interface WorkspaceKickerProps {
  children?: JSX.Element | string;
  c?: string;
  "data-testid"?: string;
  className?: string;
}

export function WorkspaceKicker(props: WorkspaceKickerProps) {
  return (
    <Text
      component="span"
      size="xs"
      tt="uppercase"
      c={props.c ?? OPTIONS_MUTED}
      className={`tracking-[0.08em] ${props.className ?? ""}`}
      data-testid={props["data-testid"] ?? "workspace-kicker"}
    >
      {props.children}
    </Text>
  );
}
