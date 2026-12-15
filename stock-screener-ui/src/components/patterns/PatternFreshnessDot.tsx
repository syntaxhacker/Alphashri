import type { PatternHitDTO } from "@/types/chartPatterns";
import { POSITIVE, TEXT_MUTED, WARNING } from "@/ui/palette";
import {
  patternFreshnessBucket,
  patternFreshnessText,
  type PatternFreshnessBucket,
} from "./patternFormat";

const BUCKET_COLOR: Record<PatternFreshnessBucket, string> = {
  fresh: POSITIVE,
  recent: WARNING,
  stale: TEXT_MUTED,
  unknown: TEXT_MUTED,
  failed: TEXT_MUTED,
};

type FreshnessHit = Pick<PatternHitDTO, "bars_ago" | "timeframe" | "end_date"> & {
  status?: PatternHitDTO["status"] | string | null;
  display_status?: string | null;
};

/**
 * 8px freshness dot before the pattern name: green ≤2 bars, amber 3–15,
 * muted >15 (and for raw-`failed` hits at any age). Decorative
 * (`aria-hidden`); the bucket sentence rides sr-only text so the colour is
 * never the only carrier of the value.
 */
export function PatternFreshnessDot(props: { hit: FreshnessHit; testId?: string }) {
  const bucket = () => patternFreshnessBucket(props.hit);
  return (
    <span
      className="inline-flex shrink-0 items-center"
      data-testid={props.testId}
      data-freshness={bucket()}
      title={patternFreshnessText(props.hit)}
    >
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ "background-color": BUCKET_COLOR[bucket()] }}
      />
      <span class="sr-only">{patternFreshnessText(props.hit)}</span>
    </span>
  );
}
