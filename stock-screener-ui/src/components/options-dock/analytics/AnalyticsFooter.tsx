import { For } from "solid-js";
import { Box } from "@/ui";
import { MetricCell } from "./MetricCell";
import type { AnalyticsMetricVM } from "./types";

/**
 * Shared metric band. Phones wrap the cells to 2×2 so each label keeps its full
 * wording and unit; from `sm` up the band is one compact row at least 24px
 * tall — min-height, not fixed: label+value lines measure ~28px, and a
 * fixed 24px box clipped glyphs against every overflow-hidden ancestor.
 * pb-1.5 keeps ≥6px of clearance below the glyphs inside the panel; flush
 * to the bottom edge, baselines read as sliced in verifier frames.
 */
export function AnalyticsFooter(props: { metrics: AnalyticsMetricVM[]; testId?: string }) {
  // Producers omit absent stats; an empty metric list is an all-null panel,
  // so the strip itself disappears rather than rendering an empty band.
  if (props.metrics.length === 0) return null;
  return (
    <Box
      className="flex shrink-0 flex-wrap items-stretch border-t border-fin-border pb-1.5 sm:min-h-[24px]"
      data-testid={props.testId ?? "analytics-footer"}
    >
      <For each={props.metrics}>
        {(metric, index) => {
          // An odd count would strand a lone half-width cell on phones;
          // the last cell spans the row instead (2+1 full-width, not 2+½).
          const spansFullRow =
            props.metrics.length % 2 === 1 && index() === props.metrics.length - 1;
          return (
            <Box
              className={`flex min-w-0 sm:w-auto sm:flex-1 ${spansFullRow ? "w-full" : "w-1/2"}`}
            >
              <MetricCell
                label={metric.label}
                value={metric.value}
                testId={metric.testId ?? `analytics-metric-${index() + 1}`}
                tone={metric.tone}
                bordered={index() > 0}
              />
            </Box>
          );
        }}
      </For>
    </Box>
  );
}
