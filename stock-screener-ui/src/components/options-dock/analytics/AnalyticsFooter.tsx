import { For } from "solid-js";
import { Box } from "@/ui";
import { MetricCell } from "./MetricCell";
import type { AnalyticsMetricVM } from "./types";

/**
 * Shared metric band. Phones wrap the cells to 2×2 so each label keeps its full
 * wording and unit; from `sm` up the band is one compact 24px row.
 */
export function AnalyticsFooter(props: { metrics: AnalyticsMetricVM[]; testId?: string }) {
  return (
    <Box
      className="flex shrink-0 flex-wrap items-stretch border-t border-fin-border sm:h-[24px]"
      data-testid={props.testId ?? "analytics-footer"}
    >
      <For each={props.metrics}>
        {(metric, index) => (
          <Box className="flex w-1/2 min-w-0 sm:w-auto sm:flex-1">
            <MetricCell
              label={metric.label}
              value={metric.value}
              testId={metric.testId ?? `analytics-metric-${index() + 1}`}
              tone={metric.tone}
              bordered={index() > 0}
            />
          </Box>
        )}
      </For>
    </Box>
  );
}
