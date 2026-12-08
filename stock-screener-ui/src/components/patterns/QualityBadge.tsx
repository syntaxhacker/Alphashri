import { Badge, Text, Tooltip } from "@/ui";
import type { PatternQuality } from "@/types/chartPatterns";
import { QUALITY_INFO } from "@/config/patternCatalog";
import { qualityBadgeTone, qualityLabel } from "./patternTone";

export interface QualityBadgeProps {
  quality: PatternQuality | string | null | undefined;
  "data-testid"?: string;
}

export function QualityBadge(props: QualityBadgeProps) {
  const key = () => String(props.quality ?? "").toLowerCase();
  const info = () => QUALITY_INFO[key() as keyof typeof QUALITY_INFO];
  const label = () => qualityLabel(props.quality);
  const testId = () => props["data-testid"];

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
