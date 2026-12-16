import { splitProps, type JSX } from "solid-js";
import { Badge, Tooltip } from "@/ui";
import type { PatternStatus } from "@/types/chartPatterns";
import type { DisplayStatus, DisplayTone } from "./patternDisplayStatus";
import { statusBadgeTone, statusLabel, type BadgeTone } from "./patternTone";

export interface StatusBadgeProps {
  status: PatternStatus | string | null | undefined;
  display?: DisplayStatus | null;
  "data-testid"?: string;
  size?: "xs" | "sm";
  tooltip?: string;
  title?: string;
  className?: string;
  style?: JSX.CSSProperties;
}

function toneToBadgeTone(tone: DisplayTone): BadgeTone {
  return tone === "neutral" ? "default" : tone;
}

// One pill presentation for every surface; callers never restate this chrome
// (previously copied verbatim by the card and narrow renderers).
const CANONICAL_STYLE: JSX.CSSProperties = {
  border: "0",
  "text-transform": "none",
  "letter-spacing": "normal",
};

export function StatusBadge(props: StatusBadgeProps) {
  const [local] = splitProps(props, ["status", "display"]);
  const key = () => String(local.status ?? "").toLowerCase();
  // Canonical label is verbatim everywhere: the display label when supplied,
  // otherwise the catalogue status label uppercased (same form
  // `patternDisplayStatus` produces for a raw status).
  const label = () =>
    local.display ? local.display.label : statusLabel(local.status).toUpperCase();
  const color = () =>
    local.display ? toneToBadgeTone(local.display.tone) : statusBadgeTone(local.status);
  const badge = (
    <Badge
      color={color()}
      variant="light"
      size={props.size ?? "sm"}
      data-testid={props["data-testid"] ?? `patterns-status-${key() || "unknown"}`}
      {...(props.title != null ? { title: props.title } : {})}
      {...(props.className != null ? { className: props.className } : {})}
      style={{ ...CANONICAL_STYLE, ...props.style }}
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
