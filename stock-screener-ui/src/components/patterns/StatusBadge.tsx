import { splitProps, type JSX } from "solid-js";
import { Badge, Tooltip } from "@/ui";
import type { PatternStatus } from "@/types/chartPatterns";
import type { DisplayStatus, DisplayTone } from "./patternDisplayStatus";
import { statusBadgeTone, statusLabel, titleCase, type BadgeTone } from "./patternTone";

export interface StatusBadgeProps {
  status: PatternStatus | string | null | undefined;
  display?: DisplayStatus | null;
  "data-testid"?: string;
  size?: "xs" | "sm";
  uppercase?: boolean;
  tooltip?: string;
  "data-tone"?: string;
  title?: string;
  className?: string;
  style?: JSX.CSSProperties;
}

function toneToBadgeTone(tone: DisplayTone): BadgeTone {
  return tone === "neutral" ? "default" : tone;
}

export function StatusBadge(props: StatusBadgeProps) {
  const [local] = splitProps(props, ["status", "display"]);
  const key = () => String(local.status ?? "").toLowerCase();
  const label = () =>
    local.display
      ? props.uppercase
        ? local.display.label
        : titleCase(local.display.label)
      : statusLabel(local.status);
  const color = () =>
    local.display ? toneToBadgeTone(local.display.tone) : statusBadgeTone(local.status);
  if (props["data-tone"] != null) {
    return (
      <Badge
        data-testid={props["data-testid"]}
        data-tone={props["data-tone"]}
        size={props.size ?? "sm"}
        variant="light"
        color={color()}
        title={props.title}
        className={props.className}
        style={props.style}
      >
        {label()}
      </Badge>
    );
  }
  const badge = (
    <Badge
      color={color()}
      variant="light"
      size={props.size ?? "sm"}
      data-testid={props["data-testid"] ?? `patterns-status-${key() || "unknown"}`}
      {...(props.title != null ? { title: props.title } : {})}
      {...(props.className != null ? { className: props.className } : {})}
      {...(props.style != null ? { style: props.style } : {})}
    >
      {label()}
    </Badge>
  );
  return props.tooltip != null ? (
    <Tooltip label={props.tooltip} withArrow position="top">
      {badge}
    </Tooltip>
  ) : (
    badge
  );
}
