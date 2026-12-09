import { Badge, Text, Tooltip } from "@/ui";
import { typeSize } from "@/ui/typography";
import type { PatternQuality } from "@/types/chartPatterns";
import { qualityBadgeTone, qualityInfo, qualityLabel } from "./patternTone";

export interface QualityBadgeProps {
  quality: PatternQuality | string | null | undefined;
  "data-testid"?: string;
  variant?: "badge" | "plain";
}

export function QualityBadge(props: QualityBadgeProps) {
  const key = () => String(props.quality ?? "").toLowerCase();
  const info = () => qualityInfo(props.quality);
  const label = () => qualityLabel(props.quality);
  const testId = () => props["data-testid"];

  if (props.variant === "plain") {
    return (
      <Tooltip label={info()?.description ?? label()} position="left" withArrow>
        <Text
          data-testid={testId() ?? `patterns-quality-${key() || "unknown"}`}
          size="xs"
          c="dimmed"
          className="cursor-help shrink-0"
          style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
        >
          {label()}
        </Text>
      </Tooltip>
    );
  }

  // Missing/unknown quality is not a tier: print a plain dash, not an
  // "Unknown" pill that reads like a quality level.
  if (!info()) {
    return (
      <Text
        size="xs"
        c="dimmed"
        data-testid={testId() ?? `patterns-quality-${key() || "unknown"}`}
      >
        {label()}
      </Text>
    );
  }

  return (
    <Tooltip label={info()!.description} position="top" withArrow multiline>
      <Badge
        color={qualityBadgeTone(props.quality)}
        variant="outline"
        size="sm"
        data-testid={testId() ?? `patterns-quality-${key()}`}
      >
        {label()}
      </Badge>
    </Tooltip>
  );
}
